import { fileURLToPath } from 'node:url';
import { defineBackend } from '@aws-amplify/backend';
import { Duration, Stack } from 'aws-cdk-lib';
import * as apigw from 'aws-cdk-lib/aws-apigatewayv2';
import * as events from 'aws-cdk-lib/aws-events';
import * as eventTargets from 'aws-cdk-lib/aws-events-targets';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as sfn from 'aws-cdk-lib/aws-stepfunctions';
import * as tasks from 'aws-cdk-lib/aws-stepfunctions-tasks';
import { auth } from './auth/resource';
import { data } from './data/resource';
import { storage } from './storage/resource';
import { startProcessing } from './functions/start-processing/resource';
import { transcribeChunk } from './functions/transcribe-chunk/resource';
import { summarizeMeeting } from './functions/summarize-meeting/resource';
import { issueApiToken } from './functions/issue-api-token/resource';
import { mcpServer } from './functions/mcp-server/resource';
import { chatSend } from './functions/chat-send/resource';
import { chatAgent } from './functions/chat-agent/resource';
import { transcribeVoice } from './functions/transcribe-voice/resource';
import { liveTranscribe } from './functions/live-transcribe/resource';
import { speakMeeting } from './functions/speak-meeting/resource';
import { prepareAudio } from './functions/prepare-audio/resource';
import { SUMMARY_MODEL_ID, TRANSCRIBE_MODEL_ID } from './functions/shared/models';

const backend = defineBackend({
  auth,
  data,
  storage,
  startProcessing,
  transcribeChunk,
  summarizeMeeting,
  issueApiToken,
  mcpServer,
  chatSend,
  chatAgent,
  transcribeVoice,
  liveTranscribe,
  speakMeeting,
  prepareAudio,
});

const startFn = backend.startProcessing.resources.lambda;
const transcribeFn = backend.transcribeChunk.resources.lambda;
const summarizeFn = backend.summarizeMeeting.resources.lambda;
const liveFn = backend.liveTranscribe.resources.lambda;
const prepareFn = backend.prepareAudio.resources.lambda as lambda.Function;
const bucket = backend.storage.resources.bucket;

// Raw meeting audio is only needed until the minuta is generated.
backend.storage.resources.cfnResources.cfnBucket.lifecycleConfiguration = {
  rules: [
    { id: 'expire-meeting-audio', status: 'Enabled', prefix: 'meetings/', expirationInDays: 7 },
    // Minutas read aloud are only a cache: a later request synthesizes them again.
    { id: 'expire-minuta-speech', status: 'Enabled', prefix: 'tts/', expirationInDays: 30 },
  ],
};

// --- Bedrock permissions (least privilege: only the two models we call) ---
const pipelineStack = Stack.of(startFn);
const { account, region } = pipelineStack;
const transcribeModelPolicy = new iam.PolicyStatement({
  actions: ['bedrock:InvokeModel'],
  resources: [`arn:aws:bedrock:${region}::foundation-model/${TRANSCRIBE_MODEL_ID}`],
});
transcribeFn.addToRolePolicy(transcribeModelPolicy);
backend.transcribeVoice.resources.lambda.addToRolePolicy(transcribeModelPolicy);
liveFn.addToRolePolicy(transcribeModelPolicy);
// A "us." inference profile may route to any US Region, so its model ARN is granted in every Region it may reach.
const summaryResources = SUMMARY_MODEL_ID.startsWith('us.')
  ? [
      `arn:aws:bedrock:${region}:${account}:inference-profile/${SUMMARY_MODEL_ID}`,
      `arn:aws:bedrock:*::foundation-model/${SUMMARY_MODEL_ID.replace(/^us\./, '')}`,
    ]
  : [`arn:aws:bedrock:${region}::foundation-model/${SUMMARY_MODEL_ID}`];
summarizeFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['bedrock:InvokeModel'], resources: summaryResources }));
backend.chatAgent.resources.lambda.addToRolePolicy(
  new iam.PolicyStatement({ actions: ['bedrock:InvokeModel'], resources: summaryResources }),
);

// --- In-app chat: chat-send answers AppSync at once and hands the agent turn to chat-agent ---
backend.chatAgent.resources.lambda.grantInvoke(backend.chatSend.resources.lambda);
backend.chatSend.addEnvironment('CHAT_AGENT_FUNCTION', backend.chatAgent.resources.lambda.functionName);
// A turn that crashed half way is not run again: its tool calls (a task created, a note written) would repeat.
backend.chatAgent.resources.lambda.configureAsyncInvoke({ retryAttempts: 0 });

// --- S3 access to the audio chunks ---
bucket.grantRead(transcribeFn, 'meetings/*');
startFn.addToRolePolicy(
  new iam.PolicyStatement({
    actions: ['s3:ListBucket'],
    resources: [bucket.bucketArn],
    conditions: { StringLike: { 's3:prefix': ['meetings/*'] } },
  }),
);
startFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['s3:PutObject'], resources: [bucket.arnForObjects('meetings/*/manifest.json')] }));
// Functions that write on behalf of a meeting's owner look up the owner's username (see shared/owner.ts).
const userPool = backend.auth.resources.userPool;
for (const fn of [backend.startProcessing, backend.liveTranscribe]) {
  fn.addEnvironment('USER_POOL_ID', userPool.userPoolId);
  fn.resources.lambda.addToRolePolicy(new iam.PolicyStatement({ actions: ['cognito-idp:AdminGetUser'], resources: [userPool.userPoolArn] }));
}
// An uploaded file starts its processing on arrival (see start-processing): it reads the file's metadata.
startFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['s3:GetObject'], resources: [bucket.arnForObjects('meetings/*/source/*')] }));
// prepare-audio reads the uploaded file and writes the blocks it cuts plus their list.
prepareFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['s3:GetObject'], resources: [bucket.arnForObjects('meetings/*/source/*')] }));
prepareFn.addToRolePolicy(
  new iam.PolicyStatement({
    actions: ['s3:PutObject'],
    resources: [bucket.arnForObjects('meetings/*/parts/*'), bucket.arnForObjects('meetings/*/manifest.json')],
  }),
);
// Static ffmpeg build, fetched by scripts/fetch-ffmpeg.sh (Amplify's build runs it; it is not committed).
// A layer lands under /opt, so the binary is /opt/bin/ffmpeg.
prepareFn.addLayers(
  new lambda.LayerVersion(Stack.of(prepareFn), 'FfmpegLayer', {
    code: lambda.Code.fromAsset(fileURLToPath(new URL('./layers/ffmpeg', import.meta.url))),
    compatibleArchitectures: [lambda.Architecture.X86_64],
    description: 'Static ffmpeg for prepare-audio',
  }),
);
backend.startProcessing.addEnvironment('AUDIO_BUCKET', bucket.bucketName);
// Voice notes: read and delete only the dictated clips, never the meeting audio.
const voiceNotes = bucket.arnForObjects('meetings/*/voice/*');
backend.transcribeVoice.resources.lambda.addToRolePolicy(
  new iam.PolicyStatement({ actions: ['s3:GetObject', 's3:DeleteObject'], resources: [voiceNotes] }),
);
backend.transcribeVoice.addEnvironment('AUDIO_BUCKET', bucket.bucketName);

// --- Live transcription: each meeting block is transcribed as soon as it reaches S3 ---
// S3 publishes to EventBridge and the rule lives in this (data) stack: an S3 notification pointing at a
// function with data access would make the storage and data stacks depend on each other.
backend.storage.resources.cfnResources.cfnBucket.notificationConfiguration = {
  eventBridgeConfiguration: { eventBridgeEnabled: true },
};
const meetingBlocks = ['meetings/*-mic.wav', 'meetings/*-sys.wav'];
liveFn.addToRolePolicy(
  new iam.PolicyStatement({ actions: ['s3:GetObject'], resources: meetingBlocks.map((pattern) => bucket.arnForObjects(pattern)) }),
);
backend.liveTranscribe.addEnvironment('AUDIO_BUCKET', bucket.bucketName);
new events.Rule(pipelineStack, 'LiveTranscribeRule', {
  description: 'Transcribes each meeting audio block on upload (voice notes never match)',
  eventPattern: {
    source: ['aws.s3'],
    detailType: ['Object Created'],
    detail: {
      bucket: { name: [bucket.bucketName] },
      object: { key: meetingBlocks.map((wildcard) => ({ wildcard })) },
    },
  },
  targets: [new eventTargets.LambdaFunction(liveFn, { retryAttempts: 2, maxEventAge: Duration.minutes(10) })],
});

new events.Rule(pipelineStack, 'StartOnUploadRule', {
  description: 'Starts processing a meeting when its uploaded file reaches S3',
  eventPattern: {
    source: ['aws.s3'],
    detailType: ['Object Created'],
    detail: { bucket: { name: [bucket.bucketName] }, object: { key: [{ wildcard: 'meetings/*/source/*' }] } },
  },
  targets: [new eventTargets.LambdaFunction(startFn, { retryAttempts: 2, maxEventAge: Duration.minutes(30) })],
});

// --- Step Functions pipeline: cut an uploaded file (if any), transcribe the blocks in parallel, then summarize ---
// The block list is read from S3 by a distributed Map and each transcript is saved to the table, so nothing that
// grows with the meeting passes through the state payload (256 KB): meetings of any length fit.
const prepare = new tasks.LambdaInvoke(pipelineStack, 'PrepareAudio', {
  lambdaFunction: prepareFn,
  payload: sfn.TaskInput.fromObject({
    'meetingId.$': '$.meetingId',
    'identityId.$': '$.identityId',
    'bucket.$': '$.bucket',
    'sourceKey.$': '$.sourceKey',
  }),
  payloadResponseOnly: true,
  resultPath: sfn.JsonPath.DISCARD,
})
  // A file the user can fix (no audio, unknown format, too long) is not tried again. States.ALL must come last.
  .addRetry({ errors: ['AudioError'], maxAttempts: 0 })
  .addRetry({ errors: ['States.ALL'], maxAttempts: 1, interval: Duration.seconds(5) });

const transcribeEach = new sfn.DistributedMap(pipelineStack, 'TranscribeChunks', {
  itemReader: new sfn.S3JsonItemReader({ bucket, key: sfn.JsonPath.stringAt('$.manifestKey') }),
  itemSelector: { 'bucket.$': '$$.Map.Item.Value.bucket', 'key.$': '$$.Map.Item.Value.key', 'owner.$': '$.owner' },
  maxConcurrency: 16,
  // One block that still fails after its retries leaves a short gap in the transcript, not a lost meeting.
  toleratedFailurePercentage: 5,
  resultPath: sfn.JsonPath.DISCARD,
}).itemProcessor(
  new tasks.LambdaInvoke(pipelineStack, 'TranscribeChunk', {
    lambdaFunction: transcribeFn,
    payloadResponseOnly: true,
  }).addRetry({ errors: ['States.ALL'], maxAttempts: 4, interval: Duration.seconds(3), backoffRate: 2 }),
);

const summarize = new tasks.LambdaInvoke(pipelineStack, 'SummarizeMeeting', {
  lambdaFunction: summarizeFn,
  payload: sfn.TaskInput.fromObject({
    'meetingId.$': '$.meetingId',
    'owner.$': '$.owner',
    'meetingDate.$': '$.meetingDate',
  }),
  payloadResponseOnly: true,
}).addRetry({ errors: ['States.ALL'], maxAttempts: 2, interval: Duration.seconds(5), backoffRate: 2 });

const markFailed = new tasks.LambdaInvoke(pipelineStack, 'MarkMeetingFailed', {
  lambdaFunction: summarizeFn,
  payload: sfn.TaskInput.fromObject({ mode: 'error', 'meetingId.$': '$.meetingId', 'error.$': '$.error' }),
  payloadResponseOnly: true,
});

prepare.addCatch(markFailed, { resultPath: '$.error' });
transcribeEach.addCatch(markFailed, { resultPath: '$.error' });
summarize.addCatch(markFailed, { resultPath: '$.error' });

const transcribeAndSummarize = transcribeEach.next(summarize);
const definition = new sfn.Choice(pipelineStack, 'UploadedFile?')
  .when(sfn.Condition.isString('$.sourceKey'), prepare.next(transcribeAndSummarize))
  .otherwise(transcribeAndSummarize);

const pipeline = new sfn.StateMachine(pipelineStack, 'MeetingPipeline', {
  definitionBody: sfn.DefinitionBody.fromChainable(definition),
  timeout: Duration.hours(3),
  logs: {
    destination: new logs.LogGroup(pipelineStack, 'MeetingPipelineLogs', { retention: logs.RetentionDays.ONE_MONTH }),
    level: sfn.LogLevel.ERROR,
  },
});
pipeline.grantStartExecution(startFn);
backend.startProcessing.addEnvironment('PIPELINE_ARN', pipeline.stateMachineArn);

// --- MCP server: public HTTPS endpoint, every request authenticated with a personal token ---
const mcpApi = new apigw.HttpApi(pipelineStack, 'McpApi', {
  apiName: 'minuta-facilito-mcp',
  corsPreflight: {
    allowOrigins: ['*'],
    allowMethods: [apigw.CorsHttpMethod.POST, apigw.CorsHttpMethod.OPTIONS],
    allowHeaders: ['authorization', 'content-type', 'mcp-protocol-version', 'mcp-session-id'],
  },
});
mcpApi.addRoutes({
  path: '/mcp',
  methods: [apigw.HttpMethod.POST, apigw.HttpMethod.GET, apigw.HttpMethod.DELETE],
  integration: new HttpLambdaIntegration('McpIntegration', backend.mcpServer.resources.lambda),
});
// Keeps a leaked token or a looping agent from running up costs.
const mcpStage = mcpApi.defaultStage?.node.defaultChild as apigw.CfnStage;
mcpStage.defaultRouteSettings = { throttlingRateLimit: 10, throttlingBurstLimit: 20 };

backend.addOutput({
  custom: { pipelineArn: pipeline.stateMachineArn, mcpUrl: `${mcpApi.apiEndpoint}/mcp` },
});

// --- Listening to a minuta: Amazon Polly, with each synthesized text kept in the audio bucket ---
const speakFn = backend.speakMeeting.resources.lambda;
speakFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['polly:SynthesizeSpeech'], resources: ['*'] }));
speakFn.addToRolePolicy(
  new iam.PolicyStatement({ actions: ['s3:GetObject', 's3:PutObject'], resources: [bucket.arnForObjects('tts/*')] }),
);
// Without ListBucket a missing cached file reads as AccessDenied instead of NoSuchKey.
speakFn.addToRolePolicy(
  new iam.PolicyStatement({ actions: ['s3:ListBucket'], resources: [bucket.bucketArn], conditions: { StringLike: { 's3:prefix': ['tts/*'] } } }),
);
backend.speakMeeting.addEnvironment('AUDIO_BUCKET', bucket.bucketName);

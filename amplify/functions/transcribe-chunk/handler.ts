import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
import { type Segment, type Track } from '../shared/models';
import { transcribeWav } from '../shared/voxtral';

const s3 = new S3Client();
const bedrock = new BedrockRuntimeClient();

type Input = { bucket: string; key: string };

export const handler = async ({ bucket, key }: Input): Promise<Segment> => {
  const match = key.match(/\/(\d+)-(mic|sys)\.wav$/);
  if (!match) throw new Error(`Unexpected chunk key: ${key}`);
  const startMs = Number(match[1]);
  const track = match[2] as Track;

  const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  const text = await transcribeWav(bedrock, await object.Body!.transformToByteArray());

  return { startMs, track, text };
};

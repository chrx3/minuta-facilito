import { defineFunction } from '@aws-amplify/backend';

// Converts an uploaded file of any format and length with ffmpeg (a layer, see backend.ts) and cuts it into
// speech blocks. The file is first copied to /tmp: some containers (MP4/MOV with the index at the end) cannot be read as a stream.
export const prepareAudio = defineFunction({
  name: 'prepare-audio',
  entry: './handler.ts',
  timeoutSeconds: 900,
  // ffmpeg decodes faster with more CPU, and Lambda gives CPU in proportion to memory.
  memoryMB: 3008,
  ephemeralStorageSizeMB: 10240,
  architecture: 'x86_64',
  resourceGroupName: 'data',
});

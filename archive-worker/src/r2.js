import { S3Client, GetObjectCommand, HeadObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { config } from './config.js';

let client;
const c = () => client ||= new S3Client({
  region: 'auto', endpoint: `https://${config.r2.accountId}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId: config.r2.accessKeyId, secretAccessKey: config.r2.secretAccessKey },
  requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED'
});

export const r2 = {
  async head(Key) {
    try { return { size: Number((await c().send(new HeadObjectCommand({ Bucket: config.r2.bucket, Key }))).ContentLength) }; }
    catch (e) { if (e.$metadata?.httpStatusCode === 404 || e.name === 'NotFound') return null; throw e; }
  },
  async stream(Key) { return (await c().send(new GetObjectCommand({ Bucket: config.r2.bucket, Key }))).Body; },
  async remove(Key) { await c().send(new DeleteObjectCommand({ Bucket: config.r2.bucket, Key })); }
};

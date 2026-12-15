import { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { config, r2Configured } from './config.js';

// Cloudflare R2 through its S3-compatible API. The phone uploads straight to R2 with a
// short-lived signed URL, so video never passes through this server.
export function createR2() {
  let client;
  const c = () => client ||= new S3Client({
    region: 'auto',
    endpoint: `https://${config.r2.accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: config.r2.accessKeyId, secretAccessKey: config.r2.secretAccessKey },
    requestChecksumCalculation: 'WHEN_REQUIRED',   // R2 rejects the newer default checksum headers
    responseChecksumValidation: 'WHEN_REQUIRED'
  });
  const Bucket = () => config.r2.bucket;
  return {
    get configured() { return r2Configured(); },
    presignPut: (Key, ContentType, expiresIn = 900) =>
      getSignedUrl(c(), new PutObjectCommand({ Bucket: Bucket(), Key, ContentType }), { expiresIn }),
    presignGet: (Key, filename, expiresIn = 600) =>
      getSignedUrl(c(), new GetObjectCommand({ Bucket: Bucket(), Key, ResponseContentDisposition: `inline; filename="${filename}"` }), { expiresIn }),
    remove: Key => c().send(new DeleteObjectCommand({ Bucket: Bucket(), Key })),
    // returns { size } or null when the object does not exist
    async head(Key) {
      try { const r = await c().send(new HeadObjectCommand({ Bucket: Bucket(), Key })); return { size: Number(r.ContentLength) }; }
      catch (e) { if (e.$metadata?.httpStatusCode === 404 || e.name === 'NotFound') return null; throw e; }
    }
  };
}

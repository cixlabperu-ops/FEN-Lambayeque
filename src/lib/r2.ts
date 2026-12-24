import "server-only";
import {
  CopyObjectCommand,
  DeleteObjectsCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import type { StoredPhotoRef } from "@/lib/validation/reportSchema";

let cachedR2Client: S3Client | null = null;

function getR2Config() {
  const accountId = process.env.R2_ACCOUNT_ID?.trim();
  const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY?.trim();
  const bucketName = process.env.R2_BUCKET_NAME?.trim();
  const publicUrl = process.env.NEXT_PUBLIC_R2_PUBLIC_URL?.trim();

  if (!accountId || !accessKeyId || !secretAccessKey || !bucketName || !publicUrl) {
    throw new Error(
      "Faltan variables de configuración de Cloudflare R2 (R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME, NEXT_PUBLIC_R2_PUBLIC_URL)."
    );
  }

  return {
    accountId,
    accessKeyId,
    secretAccessKey,
    bucketName,
    publicBaseUrl: publicUrl.replace(/\/+$/, ""),
  };
}

function getR2Client(): { client: S3Client; bucketName: string; publicBaseUrl: string } {
  const cfg = getR2Config();
  if (!cachedR2Client) {
    cachedR2Client = new S3Client({
      region: "auto",
      endpoint: `https://${cfg.accountId}.r2.cloudflarestorage.com`,
      credentials: {
        accessKeyId: cfg.accessKeyId,
        secretAccessKey: cfg.secretAccessKey,
      },
    });
  }
  return {
    client: cachedR2Client,
    bucketName: cfg.bucketName,
    publicBaseUrl: cfg.publicBaseUrl,
  };
}

export function buildR2PublicUrl(key: string): string {
  const { publicBaseUrl } = getR2Config();
  return `${publicBaseUrl}/${key.replace(/^\/+/, "")}`;
}

export async function uploadReportPhotoToR2(params: {
  key: string;
  buffer: Buffer;
  contentType: string;
}): Promise<StoredPhotoRef> {
  const { client, bucketName, publicBaseUrl } = getR2Client();

  await client.send(
    new PutObjectCommand({
      Bucket: bucketName,
      Key: params.key,
      Body: params.buffer,
      ContentType: params.contentType,
      CacheControl: "public, max-age=31536000, immutable",
    })
  );

  return {
    key: params.key,
    url: `${publicBaseUrl}/${params.key.replace(/^\/+/, "")}`,
  };
}

/**
 * Mueve fotografías aprobadas desde reports/pending/... hacia reports/approved/...
 * con rollback limpio si falla a mitad del proceso.
 */
export async function promotePendingPhotosInR2(
  photos: StoredPhotoRef[]
): Promise<StoredPhotoRef[]> {
  if (photos.length === 0) return [];
  const { client, bucketName, publicBaseUrl } = getR2Client();

  const promoted: StoredPhotoRef[] = [];
  const oldKeysToDelete: string[] = [];

  try {
    for (const photo of photos) {
      if (!photo.key.startsWith("reports/pending/")) {
        promoted.push(photo);
        continue;
      }

      const newKey = photo.key.replace(/^reports\/pending\//, "reports/approved/");
      await client.send(
        new CopyObjectCommand({
          Bucket: bucketName,
          CopySource: `${bucketName}/${photo.key}`,
          Key: newKey,
          MetadataDirective: "COPY",
        })
      );

      promoted.push({
        key: newKey,
        url: `${publicBaseUrl}/${newKey}`,
      });
      oldKeysToDelete.push(photo.key);
    }
  } catch (err) {
    // Limpia cualquier copia parcial en approved/ si falló un paso intermedio
    const createdKeys = promoted
      .map((p) => p.key)
      .filter((k) => k.startsWith("reports/approved/"));
    if (createdKeys.length > 0) {
      await deleteR2Objects(createdKeys).catch((cleanupErr) => {
        console.error("[r2] Error limpiando copias parciales:", cleanupErr);
      });
    }
    throw err;
  }

  if (oldKeysToDelete.length > 0) {
    await deleteR2Objects(oldKeysToDelete).catch((cleanupErr) => {
      console.error("[r2] Advertencia al borrar copias antiguas en pending/:", cleanupErr);
    });
  }

  return promoted;
}

/**
 * Eliminación física y permanente de objetos en Cloudflare R2
 * (usada para rollback de errores, rechazo en moderación y solicitudes ARCO).
 */
export async function deleteR2Objects(keys: string[]): Promise<string[]> {
  const uniqueKeys = Array.from(
    new Set(keys.map((k) => k.trim()).filter((k) => k.length > 0))
  );
  if (uniqueKeys.length === 0) return [];

  const { client, bucketName } = getR2Client();
  const res = await client.send(
    new DeleteObjectsCommand({
      Bucket: bucketName,
      Delete: {
        Objects: uniqueKeys.map((Key) => ({ Key })),
        Quiet: false,
      },
    })
  );

  if (res.Errors && res.Errors.length > 0) {
    console.error("[r2] Errores eliminando algunos objetos en R2:", res.Errors);
  }

  return (res.Deleted ?? [])
    .map((item) => item.Key)
    .filter((k): k is string => Boolean(k));
}

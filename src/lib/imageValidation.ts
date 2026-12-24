import "server-only";
import sharp from "sharp";

export const MAX_PHOTOS_PER_REPORT = 3;
export const MAX_IMAGE_FILE_BYTES = 3 * 1024 * 1024; // 3 MB por imagen subida

export class ImageValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImageValidationError";
  }
}

function hasValidImageMagicBytes(buf: Buffer): boolean {
  if (buf.length < 12) return false;

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return true;
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return true;
  }

  // WebP: "RIFF" .... "WEBP"
  const riff = buf.subarray(0, 4).toString("ascii");
  const webp = buf.subarray(8, 12).toString("ascii");
  if (riff === "RIFF" && webp === "WEBP") {
    return true;
  }

  return false;
}

export interface SanitizedImageResult {
  buffer: Buffer;
  contentType: "image/webp";
  extension: "webp";
}

/**
 * Valida tamaño y magic bytes reales (JPEG/PNG/WebP), respeta la orientación EXIF
 * mediante .rotate() ANTES de descartar todos los metadatos EXIF/GPS/cámara,
 * y re-codifica a WebP liviano.
 */
export async function sanitizeAndOptimizePhoto(
  file: File
): Promise<SanitizedImageResult> {
  if (file.size <= 0) {
    throw new ImageValidationError("Una de las fotografías está vacía.");
  }

  if (file.size > MAX_IMAGE_FILE_BYTES) {
    throw new ImageValidationError(
      "Cada fotografía debe pesar como máximo 3 MB."
    );
  }

  const rawBuffer = Buffer.from(await file.arrayBuffer());
  if (!hasValidImageMagicBytes(rawBuffer)) {
    throw new ImageValidationError(
      "Formato de imagen no válido. Solo se permiten fotografías JPG, PNG o WebP."
    );
  }

  try {
    // limitInputPixels protege contra bombas de descompresión;
    // .rotate() aplica orientación EXIF antes de que sharp elimine todos los metadatos EXIF por defecto.
    const sanitizedBuffer = await sharp(rawBuffer, {
      limitInputPixels: 40_000_000,
    })
      .rotate()
      .resize({
        width: 1280,
        height: 1280,
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality: 80 })
      .toBuffer();

    return {
      buffer: sanitizedBuffer,
      contentType: "image/webp",
      extension: "webp",
    };
  } catch (err) {
    console.error("[imageValidation] Error procesando imagen con sharp:", err);
    throw new ImageValidationError(
      "No se pudo procesar una de las fotografías. Prueba con otra imagen JPG, PNG o WebP."
    );
  }
}

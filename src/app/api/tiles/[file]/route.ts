import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import { Readable } from "stream";

const ALLOWED_FILES = new Set(["cenepred_peligro.pmtiles"]);
// Límite máximo de bytes por solicitud Range (PMTiles lee rangos de KB; evita abuso de RAM)
const MAX_RANGE_CHUNK_BYTES = 2 * 1024 * 1024; // 2 MB

async function resolveAllowedTile(file: string) {
  if (!ALLOWED_FILES.has(file)) return null;
  const safeName = path.basename(file);
  if (!ALLOWED_FILES.has(safeName)) return null;

  const filePath = path.join(process.cwd(), "public", "tiles", safeName);
  try {
    const stat = await fs.promises.stat(filePath);
    return { filePath, stat };
  } catch {
    return null;
  }
}

export async function HEAD(
  _request: NextRequest,
  context: { params: Promise<{ file: string }> }
) {
  const { file } = await context.params;
  const resolved = await resolveAllowedTile(file);
  if (!resolved) {
    return new NextResponse(null, { status: 404 });
  }

  const etag = `"${resolved.stat.size}-${Math.floor(resolved.stat.mtimeMs)}"`;
  return new NextResponse(null, {
    status: 200,
    headers: {
      "Accept-Ranges": "bytes",
      "Content-Type": "application/vnd.pmtiles",
      "Content-Length": String(resolved.stat.size),
      ETag: etag,
      "Cache-Control": "public, max-age=86400, immutable",
    },
  });
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ file: string }> }
) {
  const { file } = await context.params;
  const resolved = await resolveAllowedTile(file);
  if (!resolved) {
    return new NextResponse("Tile archive not found", { status: 404 });
  }

  const { filePath, stat } = resolved;
  const fileSize = stat.size;
  const rangeHeader = request.headers.get("range");
  const etag = `"${stat.size}-${Math.floor(stat.mtimeMs)}"`;

  const baseHeaders: Record<string, string> = {
    "Accept-Ranges": "bytes",
    "Content-Type": "application/vnd.pmtiles",
    ETag: etag,
    "Cache-Control": "public, max-age=86400, immutable",
  };

  if (request.headers.get("if-none-match") === etag && !rangeHeader) {
    return new NextResponse(null, { status: 304, headers: baseHeaders });
  }

  if (rangeHeader) {
    const match = rangeHeader.match(/^bytes=(\d+)-(\d*)$/);
    if (!match) {
      return new NextResponse("Invalid Range", {
        status: 416,
        headers: { "Content-Range": `bytes */${fileSize}` },
      });
    }

    const start = Number(match[1]);
    const requestedEnd = match[2]
      ? Math.min(Number(match[2]), fileSize - 1)
      : Math.min(start + MAX_RANGE_CHUNK_BYTES - 1, fileSize - 1);

    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(requestedEnd) ||
      start >= fileSize ||
      start > requestedEnd
    ) {
      return new NextResponse("Range Not Satisfiable", {
        status: 416,
        headers: { "Content-Range": `bytes */${fileSize}` },
      });
    }

    const end = Math.min(requestedEnd, start + MAX_RANGE_CHUNK_BYTES - 1);
    const chunkLength = end - start + 1;
    const buffer = Buffer.allocUnsafe(chunkLength);

    const handle = await fs.promises.open(filePath, "r");
    try {
      await handle.read(buffer, 0, chunkLength, start);
    } finally {
      await handle.close();
    }

    return new NextResponse(buffer, {
      status: 206,
      headers: {
        ...baseHeaders,
        "Content-Range": `bytes ${start}-${end}/${fileSize}`,
        "Content-Length": String(chunkLength),
      },
    });
  }

  // Fallback seguro sin Range: streaming asíncrono sin cargar 13 MB en RAM ni bloquear el event loop
  const nodeStream = fs.createReadStream(filePath);
  const webStream = Readable.toWeb(nodeStream) as ReadableStream;

  return new NextResponse(webStream, {
    status: 200,
    headers: {
      ...baseHeaders,
      "Content-Length": String(fileSize),
    },
  });
}

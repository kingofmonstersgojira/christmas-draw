import fs from "fs";
import path from "path";
import { del, get, head, put } from "@vercel/blob";

const PATHNAME = "santa.db";
const LOCK = "santa.lock";

let currentEtag = "";

function enabled() {
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN);
}

function missing(error) {
  const text = String(error?.message || "");
  return error?.statusCode === 404 || /not found|requested blob does not exist/i.test(text);
}

async function readStream(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

export function blobEtag() {
  return currentEtag;
}

export async function restoreDraw(filePath) {
  if (!enabled()) return false;
  try {
    const result = await get(PATHNAME, { access: "private", useCache: false });
    if (result?.statusCode !== 200 || !result.stream) return false;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, await readStream(result.stream));
    for (const extra of ["-wal", "-shm"]) {
      try { fs.unlinkSync(filePath + extra); } catch { /* no leftover journal */ }
    }
    currentEtag = result.blob?.etag || "";
    return true;
  } catch (error) {
    if (!missing(error)) console.error("Could not restore the draw.", error);
    return false;
  }
}

export async function readFreshDraw(filePath) {
  if (!enabled()) return null;
  try {
    const result = await get(PATHNAME, {
      access: "private",
      useCache: false,
      ...(currentEtag ? { ifNoneMatch: currentEtag } : {}),
    });
    if (result?.statusCode === 304 && fs.existsSync(filePath)) return null;
    if (result?.statusCode === 304) {
      const again = await get(PATHNAME, { access: "private", useCache: false });
      if (again?.statusCode !== 200 || !again.stream) return null;
      currentEtag = again.blob?.etag || "";
      return await readStream(again.stream);
    }
    if (result?.statusCode !== 200 || !result.stream) return null;
    currentEtag = result.blob?.etag || currentEtag;
    return await readStream(result.stream);
  } catch (error) {
    if (missing(error)) return null;
    throw error;
  }
}

export async function saveDraw(filePath, etag) {
  if (!enabled() || !fs.existsSync(filePath)) return etag || "";
  const bytes = fs.readFileSync(filePath);
  const result = await put(PATHNAME, bytes, {
    access: "private",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/octet-stream",
    ...(etag ? { ifMatch: etag } : {}),
  });
  currentEtag = result.etag || currentEtag;
  return currentEtag;
}

export async function acquireDrawLock() {
  if (!enabled()) return;
  const body = JSON.stringify({ until: Date.now() + 20000 });
  for (let attempt = 0; attempt < 25; attempt += 1) {
    let meta = null;
    try {
      meta = await head(LOCK);
    } catch (error) {
      if (!missing(error)) throw error;
    }
    if (!meta) {
      try {
        await put(LOCK, body, {
          access: "private",
          addRandomSuffix: false,
          allowOverwrite: false,
          contentType: "application/json",
        });
        return;
      } catch {
        /* another instance took the lock */
      }
    } else {
      let expired = true;
      try {
        const got = await get(LOCK, { access: "private", useCache: false });
        if (got?.statusCode === 200 && got.stream) {
          const parsed = JSON.parse((await readStream(got.stream)).toString());
          expired = !parsed.until || parsed.until < Date.now();
        }
      } catch {
        expired = true;
      }
      if (expired) {
        try {
          await put(LOCK, body, {
            access: "private",
            addRandomSuffix: false,
            contentType: "application/json",
            ifMatch: meta.etag,
          });
          return;
        } catch {
          /* the lock changed while we waited */
        }
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 80 + attempt * 40));
  }
  const error = new Error("The gathering is busy. Try again in a moment.");
  error.status = 503;
  throw error;
}

export async function releaseDrawLock() {
  if (!enabled()) return;
  try { await del(LOCK); } catch { /* the lock expires on its own */ }
}

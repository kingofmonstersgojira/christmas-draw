import fs from "fs";
import path from "path";
import { get, put } from "@vercel/blob";

const PATHNAME = "santa.db";

export async function restoreDraw(filePath) {
  if (!process.env.BLOB_READ_WRITE_TOKEN) return;
  try {
    const result = await get(PATHNAME, { access: "private", useCache: false });
    if (!result?.stream) return;
    const chunks = [];
    for await (const chunk of result.stream) chunks.push(chunk);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, Buffer.concat(chunks));
  } catch (error) {
    const missing = error?.statusCode === 404 || /not found/i.test(String(error?.message || ""));
    if (!missing) console.error("Could not restore the draw.", error);
  }
}

let saving = Promise.resolve();

export function rememberDraw(filePath) {
  if (!process.env.BLOB_READ_WRITE_TOKEN || !fs.existsSync(filePath)) return Promise.resolve();
  const bytes = fs.readFileSync(filePath);
  saving = saving.then(() => put(PATHNAME, bytes, {
    access: "private",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/octet-stream",
  })).catch((error) => {
    console.error("Could not save the draw.", error);
  });
  return saving;
}

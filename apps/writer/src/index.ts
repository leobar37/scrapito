/**
 * Entrypoint. Requires WRITER_HOST (explicit non-public address) and opens
 * the same single-writer SQLite file as the local CLI.
 */
import { startWriterServer } from "./serve.ts";

const dbPath = process.env.WRITER_DB_PATH ?? "data/catalog.db";
const port = Number(process.env.WRITER_PORT ?? 3210);

const handle = startWriterServer({ dbPath, port });
console.log(`scrapito-writer listening on http://${handle.hostname}:${handle.port}`);

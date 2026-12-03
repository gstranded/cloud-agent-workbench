import { createReadStream } from "node:fs";
import express, { type NextFunction, type Request, type Response } from "express";
import multer from "multer";
import type { ApiError, CreateRunRequest } from "@cloud-agent/contracts";
import { isTerminalRun } from "@cloud-agent/contracts";
import type { WorkbenchService } from "../../application/workbench-service.js";
import { WorkbenchError } from "../../domain/errors.js";

const PREVIEW_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'self'",
].join("; ");

const MAX_FILE_SIZE_BYTES = 20 * 1024 * 1024;
const MAX_FILES_COUNT = 10;

function decodeUploadFilename(raw: string): string {
  // Multer decodes multipart header filenames as latin1; recover UTF-8 when valid (e.g. Chinese names)
  try {
    const decoded = Buffer.from(raw, "latin1").toString("utf8");
    if (!decoded.includes("\uFFFD")) {
      return decoded;
    }
  } catch {
    // Fallback to raw
  }
  return raw;
}

function parseNonNegativeInt(raw: string | undefined, label: string): number | null {
  if (raw === undefined || raw === "") return null;
  if (!/^\d+$/.test(raw)) {
    throw new WorkbenchError("INVALID_CURSOR", `${label} 必须是非负整数。`, 400, "http");
  }
  const n = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new WorkbenchError("INVALID_CURSOR", `${label} 超出有效范围。`, 400, "http");
  }
  return n;
}

function encodeContentDisposition(filename: string): string {
  const asciiFallback = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const encoded = encodeURIComponent(filename);
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

export function createApp(service: WorkbenchService): express.Express {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "2mb" }));

  const uploadMiddleware = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: MAX_FILE_SIZE_BYTES,
      files: MAX_FILES_COUNT,
    },
  });

  app.get("/api/health", async (_req, res) => {
    const health = await service.getHealth();
    res.json(health);
  });

  app.post("/api/sessions", async (req, res) => {
    const title = typeof req.body?.title === "string" ? req.body.title : undefined;
    const session = await service.createSession(title);
    res.status(201).json(session);
  });

  app.get("/api/sessions", (_req, res) => {
    res.json({ sessions: service.listSessions() });
  });

  app.patch("/api/sessions/:id", (req, res) => {
    const title = typeof req.body?.title === "string" ? req.body.title : "";
    const updated = service.renameSession(String(req.params.id), title);
    res.json(updated);
  });

  app.delete("/api/sessions/:id", async (req, res) => {
    await service.deleteSession(String(req.params.id));
    res.status(204).end();
  });

  app.get("/api/sessions/:id/messages", (req, res) => {
    const data = service.getMessages(String(req.params.id));
    res.json(data);
  });

  app.post("/api/sessions/:id/runs", (req, res) => {
    const body = req.body;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new WorkbenchError("INVALID_REQUEST", "请求体必须是 JSON 对象。", 400, "http");
    }
    const raw = body as Record<string, unknown>;
    if (typeof raw.requestId !== "string" || !raw.requestId.trim()) {
      throw new WorkbenchError("INVALID_REQUEST", "requestId 必须是非空字符串。", 400, "http");
    }
    if (typeof raw.message !== "string" || !raw.message.trim()) {
      throw new WorkbenchError("INVALID_REQUEST", "message 必须是非空字符串。", 400, "http");
    }
    if (raw.fileIds !== undefined) {
      if (!Array.isArray(raw.fileIds) || raw.fileIds.some((v) => typeof v !== "string" || !v.trim())) {
        throw new WorkbenchError("INVALID_REQUEST", "fileIds 必须是非空字符串数组。", 400, "http");
      }
    }
    if (raw.retryOf !== undefined && raw.retryOf !== null) {
      if (typeof raw.retryOf !== "string" || !raw.retryOf.trim()) {
        throw new WorkbenchError("INVALID_REQUEST", "retryOf 必须是非空字符串。", 400, "http");
      }
    }
    if (raw.resetThread !== undefined && typeof raw.resetThread !== "boolean") {
      throw new WorkbenchError("INVALID_REQUEST", "resetThread 必须是布尔值。", 400, "http");
    }

    const submission: CreateRunRequest = {
      requestId: raw.requestId,
      message: raw.message,
      fileIds: (raw.fileIds as string[] | undefined) ?? [],
      retryOf: typeof raw.retryOf === "string" ? raw.retryOf : undefined,
      resetThread: typeof raw.resetThread === "boolean" ? raw.resetThread : undefined,
    };
    const { run, deduplicated } = service.submitRun(String(req.params.id), submission);
    res.status(202).json({ run, deduplicated });
  });

  app.get("/api/runs/:id", (req, res) => {
    const run = service.getRun(String(req.params.id));
    res.json(run);
  });

  app.post("/api/runs/:id/cancel", (req, res) => {
    const run = service.cancelRun(String(req.params.id));
    res.json(run);
  });

  app.get("/api/runs/:id/events", (req, res) => {
    const runId = String(req.params.id);
    // Verify run exists before starting SSE headers
    service.getRun(runId);

    const queryAfter = parseNonNegativeInt(
      typeof req.query.after === "string" ? req.query.after : undefined,
      "after",
    );
    const headerAfter = parseNonNegativeInt(
      typeof req.headers["last-event-id"] === "string" ? req.headers["last-event-id"] : undefined,
      "Last-Event-ID",
    );
    let cursor = Math.max(queryAfter ?? 0, headerAfter ?? 0);

    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();

    let closed = false;
    let draining = false;
    let pollTimer: NodeJS.Timeout | null = null;
    let heartbeatTimer: NodeJS.Timeout | null = null;
    let unsubscribe: (() => void) | null = null;

    const cleanup = (): void => {
      if (closed) return;
      closed = true;
      if (pollTimer) clearInterval(pollTimer);
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      if (unsubscribe) unsubscribe();
    };

    const writeChunk = (text: string): boolean => {
      if (closed || res.writableEnded) return false;
      const ok = res.write(text);
      if (!ok) {
        // Backpressure: pause polling until drain or close
        draining = true;
        res.once("drain", () => {
          draining = false;
          flushPending();
        });
      }
      return ok;
    };

    const flushPending = (): void => {
      if (closed || draining) return;
      try {
        while (!closed && !draining) {
          const batch = service.getEvents(runId, cursor, 50);
          for (const ev of batch) {
            cursor = ev.seq;
            const frame = `id: ${ev.seq}\nevent: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`;
            if (!writeChunk(frame)) return;
          }
          if (batch.length < 50) break;
        }

        const currentRun = service.getRun(runId);
        if (!closed && !draining && isTerminalRun(currentRun.status)) {
          // One final check for any late events before closing
          const finalBatch = service.getEvents(runId, cursor, 50);
          for (const ev of finalBatch) {
            cursor = ev.seq;
            writeChunk(`id: ${ev.seq}\nevent: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
          }
          if (finalBatch.length === 0) {
            writeChunk(`event: done\ndata: ${JSON.stringify({ runId, status: currentRun.status })}\n\n`);
            cleanup();
            res.end();
          }
        }
      } catch {
        cleanup();
        if (!res.writableEnded) res.end();
      }
    };

    req.on("close", cleanup);
    res.on("error", cleanup);

    unsubscribe = service.subscribeRun(runId, flushPending);
    pollTimer = setInterval(flushPending, 250);
    heartbeatTimer = setInterval(() => {
      if (!closed && !draining) {
        writeChunk(": ping\n\n");
      }
    }, 15_000);

    flushPending();
  });

  app.post("/api/sessions/:id/uploads", uploadMiddleware.array("files", MAX_FILES_COUNT), async (req, res) => {
    const rawFiles = (req.files as Express.Multer.File[] | undefined) ?? [];
    const uploads = rawFiles.map((file) => ({
      name: decodeUploadFilename(file.originalname),
      bytes: new Uint8Array(file.buffer.buffer, file.buffer.byteOffset, file.buffer.byteLength),
    }));
    const files = await service.uploadFiles(String(req.params.id), uploads);
    res.status(201).json({ files });
  });

  app.get("/api/sessions/:id/files", async (req, res) => {
    const files = await service.listFiles(String(req.params.id));
    res.json({ files });
  });

  app.get("/api/files/:id/content", async (req, res) => {
    const content = await service.readFileContent(String(req.params.id));
    res.json(content);
  });

  app.get("/api/files/:id/preview", async (req, res) => {
    const { absPath } = await service.resolveFileForPreview(String(req.params.id));
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Content-Security-Policy", PREVIEW_CSP);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    createReadStream(absPath).pipe(res);
  });

  app.get("/api/files/:id/download", async (req, res) => {
    const { file, absPath } = await service.resolveFileForDownload(String(req.params.id));
    res.setHeader("Content-Type", file.mime || "application/octet-stream");
    res.setHeader("Content-Disposition", encodeContentDisposition(file.displayName));
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    createReadStream(absPath).pipe(res);
  });

  // Error handler
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;

    if (err instanceof WorkbenchError) {
      const payload: ApiError = {
        error: { code: err.code, message: err.message, stage: err.stage },
      };
      res.status(err.statusCode).json(payload);
      return;
    }

    if (err instanceof multer.MulterError) {
      const code =
        err.code === "LIMIT_FILE_SIZE" || err.code === "LIMIT_FILE_COUNT"
          ? "UPLOAD_TOO_LARGE"
          : "UPLOAD_ERROR";
      const status = code === "UPLOAD_TOO_LARGE" ? 413 : 400;
      const payload: ApiError = {
        error: { code, message: `上传受限：${err.message}`, stage: "upload" },
      };
      res.status(status).json(payload);
      return;
    }

    if (err instanceof SyntaxError && "body" in err) {
      const payload: ApiError = {
        error: { code: "INVALID_JSON", message: "请求体不是有效的 JSON。", stage: "http" },
      };
      res.status(400).json(payload);
      return;
    }

    const message = err instanceof Error ? err.message : "内部服务器错误";
    const payload: ApiError = {
      error: { code: "INTERNAL_ERROR", message, stage: "server" },
    };
    res.status(500).json(payload);
  });

  return app;
}

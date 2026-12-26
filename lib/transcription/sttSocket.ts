/** Unified WebSocket transport for STT (Deepgram + OpenAI Realtime).
 *
 *  - In Electron: proxies through main-process IPC (`byok:ws-*`) so raw API
 *    keys never leave the main process and packaged CSP needs no `wss:` wildcard.
 *  - In regular browsers: opens a direct WHATWG WebSocket with subprotocol auth. */

import type { ByokWsProvider } from "@/electron/types";

export interface SttSocketOptions {
  provider: ByokWsProvider;
  url: string;
  /** Used only in browser mode when Electron IPC proxy is unavailable. */
  browserProtocols: string[];
  onOpen?: () => void;
  onMessage?: (data: string) => void;
  onError?: (err: Error) => void;
  onClose?: (ev: { code?: number; reason?: string }) => void;
}

export interface SttSocketHandle {
  isOpen: () => boolean;
  sendText: (text: string) => void;
  sendBlob: (blob: Blob) => void;
  close: () => void;
}

function makeWsId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `ws-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function openSttSocket(options: SttSocketOptions): SttSocketHandle {
  const {
    provider,
    url,
    browserProtocols,
    onOpen,
    onMessage,
    onError,
    onClose,
  } = options;
  const byokApi =
    typeof window !== "undefined" ? window.electronAPI?.byok : undefined;

  if (
    byokApi?.wsOpen &&
    byokApi.wsSend &&
    byokApi.wsClose &&
    byokApi.onWsEvent
  ) {
    const wsId = makeWsId();
    let open = false;
    let closed = false;
    let sendChain: Promise<void> = Promise.resolve();
    let pendingBlobs = 0;

    const unsubscribe = byokApi.onWsEvent((ev) => {
      if (ev.wsId !== wsId || closed) return;
      if (ev.type === "open") {
        open = true;
        onOpen?.();
      } else if (ev.type === "message" && typeof ev.data === "string") {
        onMessage?.(ev.data);
      } else if (ev.type === "error") {
        onError?.(new Error(ev.error || "STT WebSocket connection failed."));
      } else if (ev.type === "close") {
        open = false;
        closed = true;
        unsubscribe();
        onClose?.({ code: ev.code, reason: ev.reason });
      }
    });

    void byokApi
      .wsOpen({ wsId, provider, url })
      .then((res) => {
        if (!res.ok && !closed) {
          closed = true;
          unsubscribe();
          onError?.(new Error(res.error || "Failed to open STT WebSocket."));
          onClose?.({ code: 1006, reason: res.error });
        }
      })
      .catch((err) => {
        if (!closed) {
          closed = true;
          unsubscribe();
          onError?.(err instanceof Error ? err : new Error(String(err)));
          onClose?.({ code: 1006 });
        }
      });

    return {
      isOpen: () => open && !closed,
      sendText(text: string) {
        if (!open || closed) return;
        if (pendingBlobs === 0) {
          try {
            byokApi.wsSend({ wsId, data: text });
          } catch {
            /* ignore */
          }
          return;
        }
        pendingBlobs += 1;
        sendChain = sendChain.then(() => {
          try {
            if (!open || closed) return;
            byokApi.wsSend({ wsId, data: text });
          } catch {
            /* ignore */
          } finally {
            pendingBlobs -= 1;
          }
        });
      },
      sendBlob(blob: Blob) {
        if (!open || closed) return;
        pendingBlobs += 1;
        const bufPromise = blob.arrayBuffer().catch(() => null);
        sendChain = sendChain.then(async () => {
          try {
            const buf = await bufPromise;
            if (!buf || !open || closed) return;
            byokApi.wsSend({ wsId, data: new Uint8Array(buf) });
          } catch {
            /* ignore */
          } finally {
            pendingBlobs -= 1;
          }
        });
      },
      close() {
        if (closed) return;
        open = false;
        closed = true;
        unsubscribe();
        void byokApi.wsClose(wsId).catch(() => {});
      },
    };
  }

  // Browser fallback: direct WHATWG WebSocket.
  const socket = new WebSocket(url, browserProtocols);
  let closed = false;

  socket.addEventListener("open", () => {
    if (!closed) onOpen?.();
  });
  socket.addEventListener("message", (ev) => {
    if (!closed && typeof ev.data === "string") {
      onMessage?.(ev.data);
    }
  });
  socket.addEventListener("error", () => {
    if (!closed) {
      onError?.(
        new Error(
          provider === "deepgram"
            ? "Deepgram WebSocket connection failed."
            : "OpenAI Realtime WebSocket connection failed.",
        ),
      );
    }
  });
  socket.addEventListener("close", (ev) => {
    if (closed) return;
    closed = true;
    onClose?.({ code: ev.code, reason: ev.reason });
  });

  return {
    isOpen: () => !closed && socket.readyState === WebSocket.OPEN,
    sendText(text: string) {
      if (!closed && socket.readyState === WebSocket.OPEN) {
        socket.send(text);
      }
    },
    sendBlob(blob: Blob) {
      if (!closed && socket.readyState === WebSocket.OPEN) {
        socket.send(blob);
      }
    },
    close() {
      if (closed) return;
      closed = true;
      try {
        socket.close();
      } catch {
        /* already closed */
      }
    },
  };
}

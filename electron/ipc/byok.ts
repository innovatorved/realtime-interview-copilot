import { ipcMain } from "electron";

import type { ByokSetPayload } from "../types";
import { registerByokNetworkIpc } from "./byok-network";
import {
  clearByokConfig,
  getMaskedByokStatus,
  initByokConfig,
  setByokConfig,
} from "./byok-store";
import { registerByokWsIpc } from "./byok-ws";

export { initByokConfig };

export function registerByokIpc(): void {
  ipcMain.handle("byok:get-status", () => getMaskedByokStatus());

  ipcMain.handle("byok:set", (_e, partial: ByokSetPayload) =>
    setByokConfig(partial),
  );

  ipcMain.handle("byok:clear", () => clearByokConfig());

  registerByokNetworkIpc();
  registerByokWsIpc();
}

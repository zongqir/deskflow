import type { MessageDict } from "../en/index.js";
import { zhCommon } from "./common.js";
import { zhCanvas } from "./canvas.js";
import { zhModals } from "./modals.js";
import { zhToasts } from "./toasts.js";

export const zhMessages: MessageDict = {
  ...zhCommon,
  ...zhCanvas,
  ...zhModals,
  ...zhToasts,
};

import { enCommon } from "./common.js";
import { enCanvas } from "./canvas.js";
import { enModals } from "./modals.js";
import { enToasts } from "./toasts.js";

export const enMessages = {
  ...enCommon,
  ...enCanvas,
  ...enModals,
  ...enToasts,
} as const;

export type MessageKey = keyof typeof enMessages;
export type MessageDict = Record<MessageKey, string>;

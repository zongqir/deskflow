import { registerLocaleMessages } from "../shared/i18n/index.js";
import { enMessages } from "../shared/i18n/locales/en/index.js";
import { zhMessages } from "../shared/i18n/locales/zh/index.js";

registerLocaleMessages("en", enMessages);
registerLocaleMessages("zh-CN", zhMessages);

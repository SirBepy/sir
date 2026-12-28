import { showView } from "../../navigation";
import type { BuiltinHandler } from "./index";

export const showConfig: BuiltinHandler = () => {
  showView("settings");
};

// Lands on the Permissions page itself, where an allow rule can be added.
export const showPermissions: BuiltinHandler = () => {
  showView("settings-permissions");
};

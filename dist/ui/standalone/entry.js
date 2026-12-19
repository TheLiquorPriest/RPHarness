// PLAN §4. Browser entry served by the daemon. Respect a reverse proxy's base path.
import { mountStandaloneApp } from "./app.js";
const root = document.getElementById("rph-root");
mountStandaloneApp(root, { wsUrl: new URL(".", location.href).href, theme: root.dataset.theme });
//# sourceMappingURL=entry.js.map
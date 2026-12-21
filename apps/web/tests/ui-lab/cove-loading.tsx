import { createRoot } from "react-dom/client";
import { CoveRoundtable } from "../../src/components/agent-inspector/CoveRoundtable";
import { activatePrincipal } from "../../src/lib/identity";
import "../../src/components/agent-inspector/agent-inspector.css";

// Synthetic loopback-only stance; the QA driver supplies the model directory.
const owner = "11111111-1111-4111-8111-111111111111";
activatePrincipal({ id: owner, username: "cove-loading-fixture", displayName: "Cove QA" });
createRoot(document.getElementById("root")!).render(
  <div className="agent-inspector" style={{ display: "flex", flexDirection: "column", position: "fixed", inset: 8, width: "auto" }}>
    <CoveRoundtable owner={owner} t={zh => zh} close={() => undefined}/>
  </div>,
);

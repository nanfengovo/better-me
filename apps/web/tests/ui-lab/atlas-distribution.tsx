import React from "react";
import { createRoot } from "react-dom/client";
import "../../src/index.css";
import "../../src/studio.css";
import "../../src/components/confirmation.css";
import "../../src/theme.css";
import "../../src/components/workspace-ui.css";
import "../../src/atelier.css";
import "../../src/themes/workspace-theme.css";
import "../../src/components/responsive-workspace.css";
import "../../src/components/studio-workbench.css";
import "../../src/components/studio-materials.css";
import "../../src/components/scroll-perf.css";
import "../../src/design-system/tokens.css";
import "../../src/design-system/primitives.css";
import "../../src/styles/global-mobile.css";
import { UiPreferencesProvider } from "../../src/lib/ui-preferences";
import AtlasWorkspace from "../../src/components/AtlasWorkspace";

// No live index is connected. Use the built-in demo from the data selector.
const offline = async () => undefined;
const noop = () => {};
createRoot(document.getElementById("root")!).render(
  <UiPreferencesProvider initialPreferences={{ locale: "zh", theme: "light" }}>
    <AtlasWorkspace active onAnalyze={noop} onSaveOpportunity={noop} devJobIndex={offline} />
  </UiPreferencesProvider>,
);

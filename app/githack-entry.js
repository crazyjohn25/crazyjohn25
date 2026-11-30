import React from "react";
import { createRoot } from "react-dom/client";
import DeskClient from "./desk-client";
import { createBrowserDeskAdapter } from "../lib/engine/browser-desk.mjs";

async function bootstrap() {
  if (typeof window !== "undefined") {
    window.__GITHACK_STATIC__ = true;
  }
  const container = document.getElementById("root");
  if (!container) return;

  const adapter = createBrowserDeskAdapter({
    snapshotUrl: "./snapshot.json",
    enableNetwork: true,
  });

  let initialBoard = null;
  let initialView = null;
  try {
    [initialBoard, initialView] = await Promise.all([
      adapter.getBoard({ fastOnly: true }),
      adapter.getAsset("btc", "1d", { fastOnly: true }),
    ]);
  } catch {
    initialBoard = null;
    initialView = null;
  }

  const root = createRoot(container);
  root.render(
    <DeskClient
      initialBoard={initialBoard}
      initialView={initialView}
      apiAdapter={adapter}
      staticMode
    />,
  );
}

bootstrap();

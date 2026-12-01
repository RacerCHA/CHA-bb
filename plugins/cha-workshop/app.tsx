import React from "react";
import { definePluginApp, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { References } from "./References";
import { Gallery } from "./Gallery";
import { Editor } from "./Editor";
import "./style.css";
function Panel({ subPath }: { subPath: string }) {
  const nav = useBbNavigate(),
    go = (subPath: string) => nav.toPluginPanel("studio", { subPath });
  const id = /^p\/([a-zA-Z0-9_-]+)$/.exec(subPath)?.[1];
  if (subPath === "references")
    return (
      <main className="cw cw-gallery">
        <div className="cw-library">
          <header className="cw-library-header">
            <button onClick={() => go("")}>‹ Мастерская</button>
            <h1>Библиотека референсов</h1>
          </header>
          <References />
        </div>
      </main>
    );
  return id ? (
    <Editor key={id} id={id} back={() => go("")} />
  ) : (
    <Gallery library={() => go("references")} open={(id) => go("p/" + id)} />
  );
}
export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "studio",
    title: "CHA 3D Engineering",
    path: "studio",
    icon: "Box",
    component: Panel,
  });
});

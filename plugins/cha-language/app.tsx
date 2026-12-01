import { useLayoutEffect } from "react";
import { definePluginApp, useSettings } from "@get-bb/plugin-sdk/app";
import { makeTranslator } from "./translate.js";
import { mountRenderer } from "./renderer.js";
import dictionary from "./ru.json";

const translate = makeTranslator(dictionary);
let activeLanguage: "ru" | "en" = "ru";
let renderer: ReturnType<typeof mountRenderer> | null = null;

function LanguagePreference() {
  const { values, isLoading } = useSettings();
  useLayoutEffect(() => {
    if (isLoading) return;
    activeLanguage = values?.language === "English" ? "en" : "ru";
    renderer?.setLanguage(activeLanguage);
  }, [isLoading, values?.language]);
  return null;
}

export default definePluginApp(app => {
  app.contentScripts.register({
    id: "localize-interface",
    mount(context) {
      const current = mountRenderer(context, translate);
      renderer = current;
      current.setLanguage(activeLanguage);
      return () => {
        current.dispose();
        if (renderer === current) renderer = null;
      };
    }
  });
  app.slots.experimental_appOverlay({
    id: "observe-language-preference",
    component: LanguagePreference
  });
});

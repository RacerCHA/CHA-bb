// These are BB's content and identity surfaces. Translate the surrounding shell only.
const PROTECTED = [
  "script", "style", "noscript", "template", "svg", "iframe", "webview", "canvas",
  "code", "pre", "kbd", "samp", "option:not([value])",
  "[translate=no]", ".notranslate", ".whitespace-pre-wrap[title]",
  ".monaco-editor", ".cm-editor", ".xterm", ".prose", ".markdown-body",
  "[data-timeline-items]", "[data-timeline-row-id]", "[data-message-column]",
  "[data-question-form]", "[data-markdown-preview]", "[data-thread-toc]", "[data-thread-header-rows]",
  "[data-file-preview-scroll-container]", "[data-testid=plugin-file-opener-tab-content]",
  "[data-diff]", "[data-file]", "[data-inline-vis-document]", "[data-prompt-stack-peek]",
  "[data-resource-prompt-content]", "[data-automation-script-scroll]", "[data-skill-content-viewport]",
  "[data-sidebar-thread-id]", ".bb-thread-title", "[data-thread-row-metadata]",
  "[data-sidebar-thread-provider]", "[data-sidebar-thread-cross-project]", "[data-sidebar-drag-title]",
  "[data-sidebar-rename-row] .truncate[title]", "[data-sidebar-project-id] .truncate",
  "[data-root-compose-mobile-recents] ul", "a[href^='/threads/']", "a[href*='/threads/']",
  "[data-machine-target-content]", "[data-machine-picker-list] [role=option]",
  "[data-machine-row] .truncate", "[data-branch-picker-row]", "[data-promptbox-project-control]",
  "[cmdk-item] .truncate", "[data-tab-pill]:has([data-tab-pill-close]) button:not([data-tab-pill-close])",
  "[data-promptbox-attachments]", "[data-prompt-mention]", "[data-promptbox-typeahead-menu]",
  "[data-thread-context-card-row]", "[data-palette-thread-details]",
  "[data-testid=command-palette] [role=option]:not([data-palette-action-kind])",
  "[data-panel-new-tab-item][role=option]:not(#file-search-result-open-browser):not(#file-search-result-start-terminal)",
  "[data-notification-body]", "[data-testid=notification-row]", "[data-resource-row] .truncate",
  "[data-resource-row] .line-clamp-2", "[data-bb-plugin=memory] tr:not(:has([colspan])) > td:nth-child(-n+2)",
  "[data-bb-plugin$=prompt-library] [role=option]", "[data-bb-plugin$=prompt-library] [role=region]",
  "[data-bb-plugin=simple-notes]", "[data-bb-plugin=tasks] [data-task-key]",
  "[data-bb-plugin=side-chat] .whitespace-pre-wrap", "[data-bb-plugin=workflows] .whitespace-pre-wrap",
  "[data-bb-plugin=genui] iframe", "[data-app-browser] [role=document]",
  "[data-release-notes-scroll]", "[data-sent-message-inline-editor-host]"
].join(",");

const EDITOR = "input,textarea,[contenteditable]:not([contenteditable=false]),[role=textbox],.ProseMirror";
const IGNORE_CONTENT = PROTECTED + "," + EDITOR;
const LABELS = ["title", "aria-label", "aria-description", "aria-valuetext", "placeholder"];
const TIMELINE = "[data-timeline-items],[data-timeline-row-id],[data-message-column]";
const SUMMARY = "span[title].min-w-0.max-w-full.leading-5";
const TIMELINE_LABELS = new Set([
  "Copy message", "Edit message", "Message actions", "Add to chat", "Copy link",
  "Fork into new thread", "Copy code", "Copied", "Read aloud", "Stop reading"
]);
const TIME = /^(?:\d+(?:[.,]\d+)?\s*(?:ms|h|m|s)\s*)+$/i;
const SUMMARY_TITLE = /^(?:Working|Worked|Thinking|Thought)(?: for)?(?: (?:\d+(?:[.,]\d+)?\s*(?:ms|h|m|s)\s*)+)?$/i;
const COMPOSER = "[data-promptbox-editor-content] .ProseMirror";
const COMPOSER_INPUT = "[data-promptbox-editor-content] .ProseMirror[data-placeholder]";

// A document title can be the exact name of a project, a thread or a document.
function isStaticPageTitle(doc) {
  return /^\/(?:settings(?:\/|$)|(?:skills|automations|plugins)\/?$|$)/.test(doc.location.pathname);
}

export function mountRenderer({ signal }, translate) {
  const doc = document;
  const html = doc.documentElement;
  const initialLang = html.getAttribute("lang");
  const records = new Map();
  const hintRules = new Set();
  let hintStyle;
  let language;
  let disposed = false;
  const observer = new MutationObserver(handleChanges);

  function read(node, key) {
    return key === null ? node.data : node.getAttribute(key);
  }

  function write(node, key, value) {
    if (key === null) node.data = value;
    else node.setAttribute(key, value);
  }

  function update(node, key, localize = translate) {
    const value = read(node, key);
    const fields = records.get(node);
    const previous = fields?.get(key);
    if (previous && previous.shown === value) return;
    if (previous) {
      fields.delete(key);
      if (!fields.size) records.delete(node);
    }
    if (!value || value.length > 4096 || !/[a-z]/i.test(value)) return;
    const shown = localize(value);
    if (shown === value) return;
    const entry = records.get(node) || new Map();
    entry.set(key, { source: value, shown });
    records.set(node, entry);
    write(node, key, shown);
  }

  function restore(node, fields) {
    for (const [key, { source, shown }] of fields) {
      if (read(node, key) === shown) write(node, key, source);
    }
    records.delete(node);
  }

  // Tiptap observes mutations inside its editing surface. Localize its visual
  // hint with CSS while keeping its document, undo stack and selection intact.
  function composerHint(el) {
    const source = el.getAttribute("data-placeholder");
    if (!source || source.length > 512 || hintRules.has(source)) return;
    const shown = translate(source);
    if (shown === source) return;
    if (!hintStyle) {
      hintStyle = doc.createElement("style");
      doc.head.append(hintStyle);
    }
    const selector = COMPOSER + '[data-placeholder="' + CSS.escape(source) + '"]';
    hintStyle.sheet.insertRule(selector + ' p.is-editor-empty:first-child::before { content: "' + CSS.escape(shown) + '" !important; }');
    hintRules.add(source);
  }

  function timelineElement(el) {
    // BB's message toolbar and code-block toolbar expose static icon labels.
    // Neither the text nor any attribute of the message itself is a candidate.
    if (el.matches("button[aria-label]") &&
        el.closest("[data-message-column],[data-clipboard-ignore]")) {
      const label = el.getAttribute("aria-label");
      if (TIMELINE_LABELS.has(label)) update(el, "aria-label");
      return;
    }
    if (!el.matches(SUMMARY) || el.closest("[data-message-column],pre,code,.prose,[data-markdown-preview]")) return;
    const title = records.get(el)?.get("title")?.source ?? el.title;
    if (!SUMMARY_TITLE.test(title)) return;
    update(el, "title");
    for (const part of el.children) {
      const text = part.firstChild;
      if (part.childNodes.length !== 1 || text.nodeType !== 3 ||
          !part.matches("span.shrink-0.whitespace-pre")) continue;
      if (SUMMARY_TITLE.test(text.data)) update(text, null);
      else if (part.classList.contains("tabular-nums") && TIME.test(text.data)) {
        update(text, null, value => value.replace(/(\d)\s*(ms|h|m|s)\b/gi,
          (_, digit, unit) => digit + " " + ({ ms: "мс", h: "ч", m: "мин", s: "с" })[unit.toLowerCase()]));
      }
    }
  }

  function scanTimeline(root) {
    const el = root.nodeType === 1 ? root : root.parentElement;
    if (!el || el.closest("pre,code,.prose,[data-markdown-preview],[translate=no],[contenteditable=true]")) return;
    const summary = el.closest(SUMMARY);
    if (summary) timelineElement(summary);
    if (root.nodeType !== 1) return;
    timelineElement(el);
    for (const child of el.querySelectorAll("button[aria-label]," + SUMMARY)) timelineElement(child);
  }

  function visit(el) {
    if (el.matches(TIMELINE)) {
      scanTimeline(el);
      return false;
    }
    if (el.matches(PROTECTED)) return false;
    if (el.localName === "title" && !isStaticPageTitle(doc)) return false;
    for (const key of LABELS) {
      if (el.hasAttribute(key)) update(el, key);
    }
    if (el.matches(COMPOSER_INPUT)) composerHint(el);
    return !el.matches(EDITOR);
  }

  function scan(root) {
    if (!root.isConnected || root.ownerDocument !== doc) return;
    if (root.parentElement?.closest(TIMELINE)) {
      scanTimeline(root);
      return;
    }
    if (root.parentElement?.closest(IGNORE_CONTENT)) return;
    if (root.nodeType === 3) {
      if (root.parentElement?.localName !== "title" || isStaticPageTitle(doc)) update(root, null);
      return;
    }
    if (root.nodeType !== 1 || !visit(root)) return;
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (node.nodeType === 3) {
          update(node, null);
          return NodeFilter.FILTER_ACCEPT;
        }
        return visit(node) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      }
    });
    while (walker.nextNode()) { /* walk only the unprotected parts of this subtree */ }
  }

  function observe() {
    observer.observe(html, {
      childList: true, characterData: true, subtree: true, attributes: true,
      attributeFilter: [...LABELS, "data-placeholder", "contenteditable", "translate"]
    });
  }

  function handleChanges(changes) {
    if (language !== "ru" || disposed) return;
    // Keep our own text and accessibility writes out of the observer's queue.
    observer.disconnect();
    try {
      const added = new Set();
      const fields = new Map();
      const contexts = new Set();
      let removed = false;
      const moved = new Set();
      for (const change of changes) {
        const target = change.target;
        if (change.type === "childList") {
          const timeline = target.closest?.(TIMELINE);
          if (!timeline && target.closest?.(IGNORE_CONTENT)) continue;
          for (const node of change.addedNodes) added.add(node);
          if (change.removedNodes.length) {
            removed = true;
            for (const node of change.removedNodes) {
              if (node.isConnected) moved.add(node);
            }
          }
        } else if (change.type === "attributes" &&
            ["contenteditable", "translate"].includes(change.attributeName)) {
          contexts.add(target);
          added.add(target);
        } else {
          const keys = fields.get(target) || new Set();
          keys.add(change.type === "characterData" ? null : change.attributeName);
          fields.set(target, keys);
        }
      }
      // A host write owns the new value, even when it happens to equal our
      // Russian rendering. Never roll that value back to an older source.
      for (const [node, keys] of fields) {
        const entry = records.get(node);
        if (entry) {
          for (const key of keys) entry.delete(key);
          if (!entry.size) records.delete(node);
        }
      }
      if (removed || contexts.size) {
        const reclassified = [...contexts, ...moved];
        for (const [node, entry] of records) {
          // Detached nodes have no reason to stay in this generation's map.
          // Only revisit selector boundaries for a reparented or reclassified
          // subtree. A streaming row removal never rescans every shell label.
          if (!node.isConnected || node.ownerDocument !== doc ||
              reclassified.some(root => root.contains(node))) restore(node, entry);
        }
      }
      for (const node of added) {
        if (!added.has(node.parentNode)) scan(node);
      }
      for (const [node, keys] of fields) {
        if (added.has(node) || !node.isConnected) continue;
        if (node.nodeType === 3) {
          scan(node);
        } else if (node.closest(TIMELINE)) {
          timelineElement(node);
        } else if (!node.closest(PROTECTED) && !node.parentElement?.closest(EDITOR)) {
          for (const key of keys) {
            if (key === "data-placeholder") {
              if (node.matches(COMPOSER_INPUT)) composerHint(node);
            } else update(node, key);
          }
        }
      }
    } finally {
      if (!disposed && language === "ru") observe();
    }
  }

  function deactivate() {
    // Account for React writes made synchronously immediately before toggling.
    const pending = observer.takeRecords();
    if (pending.length) handleChanges(pending);
    observer.disconnect();
    for (const [node, entry] of records) restore(node, entry);
    hintStyle?.remove();
    hintStyle = undefined;
    hintRules.clear();
  }

  function setLanguage(next) {
    if (disposed || language === next || (next !== "ru" && next !== "en")) return;
    if (language === "ru") deactivate();
    language = next;
    html.lang = next;
    if (next === "ru") {
      scan(html);
      observe();
    }
  }

  function dispose() {
    if (disposed) return;
    if (language === "ru") deactivate();
    disposed = true;
    signal?.removeEventListener("abort", dispose);
    if (html.lang === language) {
      if (initialLang === null) html.removeAttribute("lang");
      else html.setAttribute("lang", initialLang);
    }
  }

  if (signal?.aborted) dispose();
  else signal?.addEventListener("abort", dispose, { once: true });
  return { setLanguage, dispose };
}

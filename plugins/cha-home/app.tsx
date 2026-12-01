import {
  definePluginApp,
  experimental_Icon as Icon,
  experimental_useSidebarThreads as useThreads,
  useRpc,
  useBbNavigate,
  type ExperimentalSidebarNavigationProps,
} from "@get-bb/plugin-sdk/app";
import { Dashboard } from "./Dashboard";
import { Organizer, Badges, useOrganizer } from "./Organizer";
import { contract, relevance, labels } from "./contract";
import { usePublishCatalog } from "./navigation";
import "./style.css";

// Delegate the rail to BB so its plugin ordering, overflow, menus and shortcuts
// survive. Only the unmodified Home activation should always open the dashboard.
function Rail({
  experimental_Original: NativeRail,
}: ExperimentalSidebarNavigationProps) {
  usePublishCatalog();
  const nav = useBbNavigate();
  return (
    <div
      className="cha-native-rail"
      onClickCapture={(e) => {
        if (
          e.metaKey ||
          e.ctrlKey ||
          e.shiftKey ||
          e.altKey ||
          !(e.target instanceof Element)
        )
          return;
        const button = e.target.closest("button");
        if (!button?.querySelector('[data-icon="Home"]')) return;
        e.preventDefault();
        e.stopPropagation();
        nav.toCompose();
      }}
    >
      <NativeRail />
    </div>
  );
}
function NewThread() {
  const nav = useBbNavigate();
  return (
    <button
      className="cha-icon"
      title="Новый тред"
      onClick={() => nav.toCompose({ focusPrompt: true })}
    >
      <Icon name="Plus" />
    </button>
  );
}
export default definePluginApp((app) => {
  // The compact compose layout puts recents and a large spacer before all
  // homepage sections. Keep the pinned composer and make apps reachable first.
  app.contentScripts.register({
    id: "compact-home",
    mount: () => {
      const style = document.createElement("style");
      style.textContent = `#root-compose-main-panel section:has(>div.contents .cha-desk)>h2:first-child{display:none}
    @media(max-width:767px){
      #root-compose-main-panel .overscroll-contain:has(.cha-desk) .min-h-full:has(.cha-desk)>div:first-child:empty{height:0!important}
      #root-compose-main-panel div:has(>section.md\\:hidden):has(.cha-desk){display:flex;flex-direction:column}
      #root-compose-main-panel div:has(>section.md\\:hidden):has(.cha-desk)>section{order:1}
    }`;
      document.head.append(style);
      return () => style.remove();
    },
  });
  app.slots.homepageSection({
    id: "desk",
    title: "Рабочий стол",
    component: Dashboard,
  });
  app.slots.experimental_sidebarNavigation({
    id: "rail",
    title: "Главная CHA",
    placement: "rail",
    component: Rail,
    headerComponent: NewThread,
  });
  app.slots.experimental_threadList({
    id: "organizer",
    title: "Треды и группы CHA",
    component: Organizer,
  });
  app.slots.experimental_threadRowMetadata({
    id: "labels",
    order: 0,
    useData: () => ({
      state: useOrganizer().data,
      projects: useThreads().projects,
    }),
    component: ({ thread, data }) => (
      <Badges
        thread={thread}
        state={data.state}
        project={
          data.projects.find((p) => p.id === thread.projectId && !p.isPersonal)
            ?.name
        }
      />
    ),
  });
  app.slots.experimental_threadAction({
    id: "relevance",
    title: "Актуальность",
    icon: "Tag",
    group: "organize",
    useData: () => ({
      rpc: useRpc<typeof contract>(),
      state: useOrganizer().data,
    }),
    item: ({ thread, data }) => ({
      label: "Актуальность",
      icon: "Tag",
      choices: {
        items: relevance.options.map((id) => ({
          id,
          label: labels[id],
          selected: id === (data.state?.marks[thread.id] ?? "neutral"),
        })),
      },
      run: async ({ value }) => {
        await data.rpc.call("mark", {
          id: thread.id,
          value: relevance.parse(value),
        });
      },
    }),
  });
});

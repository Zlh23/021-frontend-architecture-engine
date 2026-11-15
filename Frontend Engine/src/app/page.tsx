import { ResizableSplit, Tabs } from "@021/frontend-engine-ui";
import { engineProfile } from "@/ArchitectureEngine/engineProfile";
import { ScrollContentExample } from "./ScrollContentExample";
import { GraphExamples } from "./GraphExamples";
import { SelectMenuExample } from "./SelectMenuExample";
import styles from "./page.module.css";

const samples = [
  { value: "dashboard", label: "Workspace Dashboard", description: "A compact workspace layout with navigation and a detail panel." },
  { value: "editor", label: "Document Editor", description: "A writing surface with resizable context and preview panes." },
  { value: "catalog", label: "Component Catalog", description: "A browsable collection of reusable interface patterns." },
];

function ComponentNotes() {
  return <div className={styles.notes}>
    <h3>Open by default</h3>
    <p>The framework supplies useful behavior, not a fixed product design. Compose its pieces, replace the styling, or keep only the components you need.</p>
    <div className={styles.noteGrid}>
      <div><span>01</span><strong>Use the defaults</strong><small>Start quickly with ready-to-use controls.</small></div>
      <div><span>02</span><strong>Shape the surface</strong><small>Override CSS variables and scoped class names.</small></div>
      <div><span>03</span><strong>Keep control</strong><small>Use controlled values to connect your own state.</small></div>
    </div>
  </div>;
}

export default function Home() {
  return <main className={styles.page}>
    <header className={styles.header}>
      <div className={styles.brand}><span className={styles.mark}>021</span><div><strong>{engineProfile.name}</strong><small>Reusable building blocks for Next.js projects</small></div></div>
      <div className={styles.headerMeta}><span>{engineProfile.framework} · {engineProfile.router}</span><span className={styles.status}><i /> Component playground</span></div>
    </header>

    <section className={styles.intro}>
      <div><p className={styles.eyebrow}>A FLEXIBLE FRONTEND FOUNDATION</p><h1>Start with useful pieces.<br /><em>Make them yours.</em></h1></div>
      <p>021 brings reusable layout and interaction components into your project. Keep the defaults, tune the details, or compose a different experience.</p>
    </section>

    <section className={styles.playground} aria-label="Component playground">
      <div className={styles.playgroundHead}>
        <div><span className={styles.sectionIndex}>PLAYGROUND / 01</span><h2>Build a workspace from reusable parts</h2></div>
          <div className={styles.selectWrap}><span>Example layout</span><SelectMenuExample options={samples} /></div>
      </div>
      <ResizableSplit
        className={styles.demoSplit}
        firstClassName={styles.sidePane}
        secondClassName={styles.mainPane}
        defaultSize={0.32}
        minFirst={230}
        minSecond={360}
        label="Resize navigation and content panels"
        first={<div className={styles.sideContent}>
          <div className={styles.panelHeading}><span className={styles.panelDot} />Project space</div>
          <Tabs ariaLabel="Project navigation" items={[
            { id: "files", label: "Files", content: <div className={styles.fileList}><button className={styles.fileActive}>Overview</button><button>Components</button><button>Patterns</button><button>Project settings</button></div> },
            { id: "activity", label: "Activity", content: <div className={styles.activity}><span className={styles.activityDot} />Updated component catalog<small>12 minutes ago</small><span className={styles.activityDot} />Added layout guidance<small>Yesterday</small></div> },
          ]} />
          <div className={styles.sideFooter}><span>Flexible by design</span><span>↗</span></div>
        </div>}
        second={<div className={styles.contentSurface}>
          <div className={styles.contentHeading}><div><span className={styles.breadcrumb}>Project space /</span><h3>Overview</h3></div><button className={styles.moreButton} aria-label="More options">···</button></div>
          <div className={styles.summaryRow}><div><strong>Good morning, team</strong><p>Choose the components that fit your product and extend them where needed.</p></div><div className={styles.avatarStack}><i>J</i><i>M</i><i>+2</i></div></div>
          <Tabs ariaLabel="Overview sections" items={[
            { id: "overview", label: "Overview", content: <ComponentNotes /> },
            { id: "components", label: "Components", content: <div className={styles.notes}><h3>Components are composable</h3><p>Use one building block at a time or combine them into the structures your product needs.</p></div> },
            { id: "guidance", label: "Guidance", content: <div className={styles.notes}><h3>Conventions stay lightweight</h3><p>Starter defaults help teams move quickly. Your project keeps the final say.</p></div> },
          ]} />
        </div>}
      />
      <footer className={styles.playgroundFooter}><span><i /> Components are interactive</span><span>Drag the divider · Switch tabs · Open the layout menu</span></footer>
    </section>

    <section className={styles.lower}>
      <div className={styles.lowerTitle}><span className={styles.sectionIndex}>PLAYGROUND / 02</span><h2>Scrolling stays readable</h2><p>The viewport gives a quiet edge cue when more content is available.</p></div>
      <ScrollContentExample />
      <div className={styles.variables}><span>Customize with CSS variables</span><code>--fe-divider-color</code><code>--fe-tabs-gap</code><code>--fe-select-background</code></div>
    </section>

    <GraphExamples />

    <footer className={styles.pageFooter}><span>021 · {engineProfile.name}</span><span>Build a foundation, then adapt it to your project.</span></footer>
  </main>;
}

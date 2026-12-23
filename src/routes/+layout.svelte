<script lang="ts">
  import { taskHref } from "$lib/campaign-graph.ts";
  import Icon from "$lib/components/Icon.svelte";
  import Notice from "$lib/components/Notice.svelte";
  import { onMount } from "svelte";
  import { page } from "$app/state";
  import { auth, initAuth, login, logout } from "$lib/auth.svelte.ts";
  import PendingVerdicts from "$lib/components/PendingVerdicts.svelte";
  import ConstructionNotice from "$lib/components/ConstructionNotice.svelte";
  import TouchTooltip from "$lib/components/TouchTooltip.svelte";
  import { bugReportHref } from "$lib/bug-report.ts";
  import { campaignTitle } from "$lib/campaign-title.svelte.ts";
  import { writeLocal } from "$lib/local-store.ts";
  import { startNewSetup } from "$lib/wizard.svelte.ts";
  import "./theme.css";
  import "./ui.css";

  let { children } = $props();

  // A message as a detail line, starting with a capital.
  const cap = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

  // The pre-paint script in app.html has already set data-theme before mount;
  // mirror it here so the bulb reflects the active theme, and flip + persist on
  // click. Only an explicit choice is stored — a functional preference.
  let theme = $state<"light" | "dark">("light");
  onMount(() => {
    theme =
      document.documentElement.dataset.theme === "dark" ? "dark" : "light";
  });
  function toggleTheme() {
    theme = theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
    // Where storage is unavailable, the theme applies for this visit only.
    writeLocal("theme", theme);
  }

  // The main screen, the campaign view, the wizard, the pre-task editors, the
  // review view and the development unit pages are full-bleed, full-height
  // surfaces (the wizard splits into a form pane and a page-preview pane);
  // every other route keeps the narrow reading column.
  const corrector = $derived(
    page.route.id === "/[campaign]/zones/[task]" ||
      page.route.id === "/[campaign]/setup/[task]" ||
      page.route.id === "/[campaign]/align/[task]" ||
      page.route.id === "/[campaign]/review/[task]" ||
      page.route.id === "/units/[[unit]]",
  );
  const full = $derived(
    page.route.id === "/campaigns" ||
      page.route.id === "/[campaign]" ||
      page.route.id === "/new",
  );
  const onHome = $derived(page.route.id === "/campaigns");
  const inCampaign = $derived(page.route.id === "/[campaign]");
  const inWizard = $derived(page.route.id === "/new");
  // The campaign page's full-page score view (?score=) backs out to the
  // campaign, keeping its open task.
  const inScore = $derived(inCampaign && page.url.searchParams.has("score"));
  const campaignHref = $derived.by(() => {
    const task = page.url.searchParams.get("task");
    return taskHref(page.params.campaign ?? "", task);
  });

  // The back link to a campaign names it by its title once a page has read
  // it; until then the slug is its accessible name.
  const campaignTitleShown = $derived(
    campaignTitle.campaign === page.params.campaign ? campaignTitle.title : "",
  );

  // Surfaces fixed below the top bar offset themselves by its current height,
  // read as --topbar-h; narrow viewports wrap it onto a second row.
  let headerHeight = $state(56);
  $effect(() => {
    document.documentElement.style.setProperty(
      "--topbar-h",
      `${headerHeight}px`,
    );
  });

  // Resolve any existing broker session once the app mounts (client-only).
  onMount(() => {
    initAuth();
  });
</script>

<ConstructionNotice />
<TouchTooltip />

<header bind:offsetHeight={headerHeight}>
  <a class="brand" href="/campaigns">
    <img
      class="brand-light"
      src="/logo.svg"
      alt="Let's Encode"
      width="1391"
      height="400"
    />
    <img
      class="brand-dark"
      src="/logo-dark.svg"
      alt=""
      aria-hidden="true"
      width="1391"
      height="400"
    />
  </a>
  <!-- Closing a screen lands one level up: the campaign view and the wizard
       return to the listing, the corrector to the campaign it belongs to. The
       label shows only where it fits beside the arrow: otherwise it wraps onto
       a second line, which the link clips (screen readers still read it). -->
  {#if inScore}
    <a
      class="nav-link back"
      href={campaignHref}
      aria-label={campaignTitleShown ? undefined : page.params.campaign}
      ><Icon name="arrow-left" />
      {#if campaignTitleShown}<span class="backlabel">{campaignTitleShown}</span
        >{/if}</a
    >
  {:else if inCampaign || inWizard}
    <a class="nav-link back" href="/campaigns"
      ><Icon name="arrow-left" />
      <span class="backlabel">All campaigns</span></a
    >
  {:else if corrector}
    <a
      class="nav-link back"
      href={`/${encodeURIComponent(page.params.campaign ?? "")}`}
      aria-label={campaignTitleShown ? undefined : page.params.campaign}
      ><Icon name="arrow-left" />
      {#if campaignTitleShown}<span class="backlabel">{campaignTitleShown}</span
        >{/if}</a
    >
  {/if}
  <div class="topbar-right">
    {#if onHome}
      <a
        class="btn newcampaign"
        href="/new"
        title="New campaign"
        onclick={(e) => {
          // Opened in another tab, the link leaves this tab's setup alone.
          if (!e.metaKey && !e.ctrlKey && !e.shiftKey)
            startNewSetup(auth.user?.login ?? "");
        }}><Icon name="plus" /><span class="newlabel">New campaign</span></a
      >
    {/if}
    {#if auth.user}
      <div class="user">
        {#if auth.user.avatar_url}
          <img class="userimg" src={auth.user.avatar_url} alt="" />
        {/if}
        <span>{auth.user.login}</span>
        <button type="button" class="btn" onclick={() => logout()}
          >Log out</button
        >
      </div>
    {:else if auth.status === "anonymous"}
      <button type="button" class="btn" onclick={() => login()}
        >Log in with GitHub</button
      >
    {/if}
    <button
      class="btn btn-icon theme-toggle"
      type="button"
      onclick={toggleTheme}
      aria-pressed={theme === "dark"}
      aria-label={theme === "dark"
        ? "Switch to light theme"
        : "Switch to dark theme"}
      title="Toggle light / dark theme"
    >
      <svg
        class="bulb"
        viewBox="-2 -2 28 28"
        width="22"
        height="22"
        aria-hidden="true"
        focusable="false"
      >
        <g
          class="bulb-rays"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linecap="round"
        >
          <line x1="12" y1="-1.8" x2="12" y2="2" />
          <line x1="21.8" y1="2.2" x2="18.9" y2="5.1" />
          <line x1="2.2" y1="2.2" x2="5.1" y2="5.1" />
          <line x1="24.6" y1="11" x2="20.8" y2="11" />
          <line x1="-0.6" y1="11" x2="3.2" y2="11" />
        </g>
        <path
          class="bulb-glass"
          d="M12 2.6a6.2 6.2 0 0 0-3.8 11.1c.75.58 1.25 1.4 1.35 2.35h4.9c.1-.95.6-1.77 1.35-2.35A6.2 6.2 0 0 0 12 2.6Z"
        />
        <path class="bulb-filament" d="M10 12.7 12 10l2 2.7" />
        <g
          class="bulb-base"
          stroke="currentColor"
          stroke-width="1.5"
          stroke-linecap="round"
          fill="none"
        >
          <path d="M9.6 16.2v1.6h4.8v-1.6" />
          <line x1="10.4" y1="20" x2="13.6" y2="20" />
        </g>
      </svg>
    </button>
  </div>
</header>

{#snippet body()}
  {#if auth.checkFailed}
    <Notice
      tone="err"
      surface="strip"
      title="Could not check the login"
      detail={`${cap(auth.checkFailed)}. Retrying…`}
    />
  {/if}
  {#if auth.logoutFailed}
    <Notice
      tone="err"
      surface="strip"
      title="Could not log out"
      detail={`${cap(auth.logoutFailed)}. You are still logged in.`}
      ondismiss={() => (auth.logoutFailed = null)}
    />
  {/if}
  {#if auth.error}
    <Notice
      tone="err"
      surface="strip"
      title="Login failed"
      detail={cap(auth.error)}
      ondismiss={() => (auth.error = null)}
    />
  {/if}
  {@render children()}
{/snippet}

<!-- Background verdicts overlay every page: a submission's rejection must
     reach the viewer wherever they navigated to in the meantime. -->
<PendingVerdicts />

<main class:full={full || corrector}>
  {#if corrector || full}
    {@render body()}
  {:else}
    <div class="column">
      {@render body()}
    </div>
  {/if}
</main>

<footer class:workspace={corrector}>
  <span class="flong"
    >© 2026 Let's Encode! • mdw - University of Music and Performing Arts Vienna</span
  >
  <span class="fshort">© 2026 Let's Encode! · mdw</span>
  <span class="fsep" aria-hidden="true">·</span>
  <span><span class="flong">{"app last updated "}</span>{__BUILD_DATE__}</span>
  <span class="fsep" aria-hidden="true">·</span>
  <a href="https://iwk.mdw.ac.at/impressum/" target="_blank" rel="noopener"
    >Imprint</a
  >
  <span class="fsep" aria-hidden="true">·</span>
  <a href={bugReportHref(page.url.pathname)} target="_blank" rel="noopener"
    >Report a bug</a
  >
</footer>

<style>
  :global(body) {
    margin: 0;
    height: 100vh;
    height: 100dvh;
    display: flex;
    flex-direction: column;
    font-family: var(--font);
    color: var(--ink);
    background: var(--bg-alt);
  }
  header {
    flex: none;
    box-sizing: border-box;
    height: 56px;
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 0 20px;
    border-bottom: 1px solid var(--line);
    background: var(--topbar-bg);
  }
  .brand,
  .topbar-right {
    flex: none;
  }
  .topbar-right {
    display: flex;
    align-items: center;
    gap: 1.25rem;
    margin-left: auto;
  }
  .brand img {
    height: 30px;
    width: auto;
    display: block;
  }
  /* The two logo variants differ only in the wordmark colour: black text for
     light backgrounds, cream for dark. Show the one matching the theme. */
  .brand img.brand-dark {
    display: none;
  }
  :global([data-theme="dark"]) .brand img.brand-light {
    display: none;
  }
  :global([data-theme="dark"]) .brand img.brand-dark {
    display: block;
  }
  .nav-link {
    font-size: 13.5px;
    font-weight: 600;
    color: var(--ink-soft);
    text-decoration: none;
  }
  @media (hover: hover) {
    .nav-link:hover {
      color: var(--accent);
    }
  }
  .nav-link.back {
    --back-h: 24px;
    font-size: 13px;
    color: var(--link);
    margin-left: 4px;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    align-content: flex-start;
    column-gap: 4px;
    height: var(--back-h);
    overflow: hidden;
    flex: 0 1 auto;
    min-width: 0;
  }
  /* Each item fills the link's height, so a wrapped label starts below it. */
  .nav-link.back > :global(svg) {
    height: var(--back-h);
  }
  .backlabel {
    white-space: nowrap;
    line-height: var(--back-h);
  }
  /* Phones: one line — a smaller logo, a 32px back link, no login name,
     New campaign as its icon (the label stays for screen readers). */
  @media (max-width: 560px) {
    .newlabel {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
    header {
      height: 48px;
      gap: 10px;
      padding: 0 12px;
    }
    .brand img {
      height: 24px;
    }
    .topbar-right {
      gap: 8px;
    }
    .user > span {
      display: none;
    }
    .nav-link.back {
      --back-h: 32px;
      min-width: 32px;
    }
  }
  /* Windows 500px tall or less (phones in landscape): a 44px bar. */
  @media (max-height: 500px) {
    header {
      height: 44px;
    }
    .brand img {
      height: 24px;
    }
  }
  .user {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13.5px;
  }
  .user :global(.btn) {
    background: var(--bg-alt);
  }
  .userimg {
    width: 26px;
    height: 26px;
    border-radius: 50%;
  }
  main {
    flex: 1;
    min-height: 0;
    overflow: auto;
    width: 100%;
    box-sizing: border-box;
  }
  /* Default reading pages scroll on <main> (full width) so the scrollbar sits
     at the window edge, while the content stays in a centred, readable column. */
  .column {
    max-width: 760px;
    margin: 0 auto;
    padding: 2.5rem 1.5rem;
    box-sizing: border-box;
  }
  main.full {
    max-width: none;
    padding: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  footer {
    flex: none;
    white-space: nowrap;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 7px 24px;
    background: var(--topbar-bg);
    border-top: 1px solid var(--line);
    font-size: 11.5px;
    color: var(--ink-faint);
  }
  .fsep {
    color: var(--line);
  }
  /* The padding makes the links 24px tall to tap; the negative margin keeps
     it out of the footer's height. */
  footer a {
    color: inherit;
    display: inline-block;
    padding: 6px 0;
    margin: -6px 0;
  }
  /* Where the long credit and date would wrap, the short credit and the
     bare date; the links stay. */
  .fshort {
    display: none;
  }
  @media (max-width: 960px) {
    .flong {
      display: none;
    }
    .fshort {
      display: inline;
    }
  }
  @media (max-width: 560px) {
    footer {
      gap: 5px;
      padding: 6px 8px;
      font-size: 11px;
    }
  }
  /* A short window: the under-construction notice takes the footer's place
     (ConstructionNotice.svelte). A score workspace on a phone or an upright
     tablet (DOCKED_QUERY in side-panels.ts) leaves the height to the score. */
  @media (max-height: 500px) {
    footer {
      display: none;
    }
  }
  @media (orientation: portrait) and (max-width: 1100px) {
    footer.workspace {
      display: none;
    }
  }
  /* ---- Theme (light/dark) bulb toggle --------------------------------- */
  .bulb {
    display: block;
  }
  .bulb-glass {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.6;
    stroke-linejoin: round;
    transition: fill var(--dur-long) var(--ease);
  }
  .bulb-filament {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.3;
    stroke-linecap: round;
    stroke-linejoin: round;
    opacity: 0.55;
    transition: opacity var(--dur-long) var(--ease);
  }
  .bulb-rays {
    opacity: 0;
    transform-origin: 12px 11px;
    transition:
      opacity var(--dur-long) var(--ease),
      transform var(--dur-long) var(--ease);
  }
  /* Lit bulb in dark mode: a warm glowing shine so it reads as "on". */
  :global([data-theme="dark"]) .theme-toggle {
    color: #ffdf85;
  }
  :global([data-theme="dark"]) .bulb {
    filter: drop-shadow(0 0 3px rgba(255, 210, 110, 0.8));
  }
  :global([data-theme="dark"]) .bulb-glass {
    fill: rgba(255, 223, 133, 0.45);
  }
  :global([data-theme="dark"]) .bulb-filament {
    opacity: 1;
  }
  :global([data-theme="dark"]) .bulb-rays {
    opacity: 1;
  }
  @media (prefers-reduced-motion: reduce) {
    .bulb-glass,
    .bulb-filament,
    .bulb-rays {
      transition: none;
    }
  }
</style>

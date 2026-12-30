// The light and dark themes, and the header button that chooses between them, in a real browser against the real routes.
// Run with `bun run test:ui`.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { type Browser, chromium, type Page } from "playwright";
import type { SessionSource } from "../../src/adapters/types";
import { buildSnapshot } from "../../src/engine";
import { handle, type ServeDeps, state } from "../../src/serve/app";
import type { PullRequest, Snapshot } from "../../src/types";

const ROOT = join(import.meta.dir, "../..");
const TOKEN = "ui-test-token";
const READ = "2026-12-01T12:00:00.000Z";
const PHONE = { width: 390, height: 844 };
const NOW = Date.parse(READ);
const DESKTOP = { width: 1180, height: 820 };
type Scheme = "light" | "dark";
type Choice = "system" | Scheme;

let browser: Browser;
let server: ReturnType<typeof Bun.serve> | undefined;
let page: Page;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser.close();
});

afterEach(async () => {
  await page?.close();
  server?.stop(true);
  server = undefined;
});

const rendered = () => page.locator("#updated").filter({ hasText: /\d/ }).waitFor();

/** One of my PRs, waiting on its reviewer unless told otherwise. */
const pr = (number: number, over: Partial<PullRequest> = {}): PullRequest => ({
  repo: "acme/app", number, title: `PR ${number}`, url: `https://example.test/acme/app/pull/${number}`, branch: `ABC-${number}-thing`,
  base: "main", defaultBranch: "main", draft: false, reviewDecision: "REVIEW_REQUIRED", ci: "SUCCESS", mergeState: "CLEAN",
  updatedAt: "2026-11-30T00:00:00Z", author: "me", reviews: [], lastCommitAt: "2026-11-29T00:00:00Z", requestedReviewers: ["rev"],
  ...over,
});
/** One PR of each kind that puts a coloured chip or tile on the page: CI failing, ready to merge, waiting on a reviewer, and to retarget. */
const ONE_OF_EACH = [
  pr(1, { ci: "FAILURE" }),
  pr(2, { reviewDecision: "APPROVED", requestedReviewers: [] }),
  pr(3),
  pr(4, { reviewDecision: "APPROVED", requestedReviewers: [], base: "old-stack", belowMerged: 7 }),
];

/** Serves the dashboard, empty unless given PRs, and opens it on a device whose system theme is `system`. */
async function open(system: Scheme, viewport = DESKTOP, prs: PullRequest[] = []) {
  const built = buildSnapshot({ worktrees: [], myPrs: prs, reviewRequests: [], tickets: [], sessions: [], keyPattern: /^([A-Z]+-\d+)/, now: NOW, staleAfterMs: 7 * 86_400_000 });
  const snapshot: Snapshot = { schemaVersion: 4, generatedAt: READ, ...built, reviewRequests: [], sessions: [], features: [], errors: [] };
  const adapter: SessionSource = { collect: async () => [] };
  const deps: ServeDeps = {
    token: TOKEN,
    snapshot: () => snapshot,
    playbookKinds: [],
    go: async () => ({ ok: false, error: "unused" }),
    sessions: { adapter, ctx: { now: 0, env: {} }, label: "sessions (stub)" },
    openUrl: async () => {},
    runOpen: async () => {},
    changed: () => {},
    webDir: join(ROOT, "web"),
    assetsDir: join(ROOT, "assets"),
    refreshNow: async () => READ,
    mergePr: async () => ({ ok: true as const, outcome: "merged" as const }),
    rerunCi: async () => ({ ok: true as const, runs: 1 }),
    retargetPr: async () => ({ ok: true as const, base: "main" }),
    update: () => ({ kind: "update", behind: 3 }), // the header at its fullest
  };
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req, srv) => (new URL(req.url).pathname === "/ws" ? (srv.upgrade(req, { data: undefined }) ? undefined : new Response("no", { status: 400 })) : handle(req, deps)),
    websocket: { open: (ws) => void ws.send(JSON.stringify({ type: "state", ...state(deps) })), message: () => {} },
  });
  page = await browser.newPage({ timezoneId: "UTC", locale: "en-GB", colorScheme: system, viewport });
  await page.goto(`http://127.0.0.1:${server.port}/#token=${TOKEN}`);
  await rendered();
}

/** Presses the theme button until it says `choice`. */
async function choose(choice: Choice) {
  for (let presses = 0; presses < 3 && (await label()) !== `Theme: ${choice}`; presses++) await page.locator("#theme").click();
  if ((await label()) !== `Theme: ${choice}`) throw new Error(`the theme button never reached "${choice}": it says "${await label()}"`);
}

/** The device's own theme changes while the page is open. The browser tells the page on its next frame. */
async function deviceTurns(scheme: Scheme) {
  await page.emulateMedia({ colorScheme: scheme });
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
}

/** Puts the mouse on the first match, and waits for whatever fades in under it to finish. */
async function hover(selector: string) {
  const target = page.locator(selector).first();
  await target.hover();
  await target.evaluate((e) => Promise.all(e.getAnimations().map((fade) => fade.finished)));
  return target;
}

const theme = () => page.locator("html").getAttribute("data-theme");
const label = () => page.locator("#theme").getAttribute("aria-label");
/** What the page paints behind everything, as the browser resolved it. */
const background = () => page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
/** The colours the browser is told to draw its own chrome in: one per system theme. */
const chrome = () => page.locator('meta[name="theme-color"]').evaluateAll((metas) => metas.map((m) => (m as HTMLMetaElement).content));
const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** A CSS colour, such as `var(--ink)` or a color-mix of tokens, as the browser paints it: [r, g, b]. */
function resolved(colour: string) {
  return page.evaluate((css) => {
    const probe = document.createElement("i");
    probe.style.color = css;
    document.body.append(probe);
    const ink = document.createElement("canvas").getContext("2d")!;
    ink.fillStyle = getComputedStyle(probe).color;
    ink.fillRect(0, 0, 1, 1);
    probe.remove();
    return [...ink.getImageData(0, 0, 1, 1).data].slice(0, 3);
  }, colour);
}

/** WCAG relative luminance of an sRGB colour. */
function luminance(rgb: number[]) {
  const [r, g, b] = rgb.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast of one colour against another, in the page as it is now. */
async function contrast(colour: string, against: string) {
  const [a, b] = [luminance(await resolved(colour)), luminance(await resolved(against))];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** A badge's background: 15% of its state colour over the surface it sits on, the strongest tint text is written on. */
const tint = (token: string, surface: string) => `color-mix(in oklab, var(${token}) 15%, var(${surface}))`;

const LIGHT_BG = "rgb(239, 232, 217)";
const DARK_BG = "rgb(7, 10, 17)";
const LIGHT_CHROME = ["#efe8d9", "#efe8d9"];
const DARK_CHROME = ["#070a11", "#070a11"];

describe("The theme", () => {
  describe("on a device set to light", () => {
    beforeEach(() => open("light"));

    test("is light", async () => {
      expect(await theme()).toBe("light");
    });

    test("paints the page in the light background", async () => {
      expect(await background()).toBe(LIGHT_BG);
    });

    test("tells the browser to draw its controls light", async () => {
      expect(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe("light");
    });

    test("gives the browser's chrome the light background", async () => {
      expect(await chrome()).toEqual(LIGHT_CHROME);
    });

    test("says in the button's tooltip that it follows the system", async () => {
      expect(await page.locator("#theme").getAttribute("title")).toBe("Theme: system");
    });

    describe("when the device turns dark", () => {
      beforeEach(() => deviceTurns("dark"));

      test("turns dark with it", async () => {
        expect(await theme()).toBe("dark");
      });

      test("gives the browser's chrome the dark background", async () => {
        expect(await chrome()).toEqual(DARK_CHROME);
      });
    });

    describe("once Dark is chosen", () => {
      beforeEach(() => choose("dark"));

      test("is dark", async () => {
        expect(await theme()).toBe("dark");
      });

      test("paints the page in the dark background", async () => {
        expect(await background()).toBe(DARK_BG);
      });

      test("gives the browser's chrome the dark background", async () => {
        expect(await chrome()).toEqual(DARK_CHROME);
      });

      test("says the button is on dark", async () => {
        expect(await label()).toBe("Theme: dark");
      });

      describe("and the device turns dark, then light again", () => {
        beforeEach(async () => {
          await deviceTurns("dark");
          await deviceTurns("light");
        });

        test("stays dark", async () => {
          expect(await theme()).toBe("dark");
        });
      });
    });
  });

  describe("on a device set to dark", () => {
    beforeEach(() => open("dark"));

    test("is dark", async () => {
      expect(await theme()).toBe("dark");
    });

    test("paints the page in the dark background", async () => {
      expect(await background()).toBe(DARK_BG);
    });

    test("tells the browser to draw its controls dark", async () => {
      expect(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe("dark");
    });

    test("gives the browser's chrome the dark background", async () => {
      expect(await chrome()).toEqual(DARK_CHROME);
    });

    describe("once Light is chosen", () => {
      beforeEach(() => choose("light"));

      test("is light", async () => {
        expect(await theme()).toBe("light");
      });

      test("paints the page in the light background", async () => {
        expect(await background()).toBe(LIGHT_BG);
      });

      test("gives the browser's chrome the light background", async () => {
        expect(await chrome()).toEqual(LIGHT_CHROME);
      });

      test("says the button is on light", async () => {
        expect(await label()).toBe("Theme: light");
      });

      describe("and the device turns light, then dark again", () => {
        beforeEach(async () => {
          await deviceTurns("light");
          await deviceTurns("dark");
        });

        test("stays light", async () => {
          expect(await theme()).toBe("light");
        });
      });

      describe("after a reload", () => {
        beforeEach(async () => {
          await page.reload();
          await rendered();
        });

        test("is still light", async () => {
          expect(await theme()).toBe("light");
        });

        test("still says the button is on light", async () => {
          expect(await label()).toBe("Theme: light");
        });

        test("still gives the browser's chrome the light background", async () => {
          expect(await chrome()).toEqual(LIGHT_CHROME);
        });
      });

      describe("after a reload in which app.js never runs", () => {
        beforeEach(async () => {
          await page.route("**/app.js", (route) => route.abort());
          await page.reload();
        });

        test("is already light, so the dark theme never flashes", async () => {
          expect(await theme()).toBe("light");
        });

        test("already gives the browser's chrome the light background", async () => {
          expect(await chrome()).toEqual(LIGHT_CHROME);
        });
      });

      describe("then System is chosen again", () => {
        beforeEach(() => choose("system"));

        test("goes back to the device's dark", async () => {
          expect(await theme()).toBe("dark");
        });

        test("says the button follows the system", async () => {
          expect(await label()).toBe("Theme: system");
        });

        test("follows the device when it turns light", async () => {
          await deviceTurns("light");
          expect(await theme()).toBe("light");
        });

        test("follows the device after a reload", async () => {
          await page.reload();
          await rendered();
          expect(await theme()).toBe("dark");
        });
      });
    });
  });

  describe("the button", () => {
    beforeEach(() => open("dark"));

    test("steps from system to light first", async () => {
      await page.locator("#theme").click();
      expect(await label()).toBe("Theme: light");
    });

    describe("with Light chosen", () => {
      beforeEach(() => choose("light"));

      test("steps to dark next", async () => {
        await page.locator("#theme").click();
        expect(await label()).toBe("Theme: dark");
      });

      test("draws only the light icon", async () => {
        const shown = await page.locator("#theme g").evaluateAll((icons) => icons.filter((g) => getComputedStyle(g).display !== "none").map((g) => g.getAttribute("class")));
        expect(shown).toEqual(["i-light"]);
      });
    });

    describe("with Dark chosen", () => {
      beforeEach(() => choose("dark"));

      test("steps back to system next", async () => {
        await page.locator("#theme").click();
        expect(await label()).toBe("Theme: system");
      });

      test("says the same in its tooltip as in its name", async () => {
        expect(await page.locator("#theme").getAttribute("title")).toBe("Theme: dark");
      });
    });

    test("says what it changed to", async () => {
      await page.locator("#theme").click();
      expect(await page.locator("#toast").textContent()).toBe("Theme: light");
    });

    test("says it to a screen reader too", async () => {
      await page.locator("#theme").click();
      expect(await page.getByRole("status").textContent()).toBe("Theme: light");
    });
  });

  // An installed app's clock is white whatever the theme, so the light theme puts a band of ink behind it.
  // Chromium can't be told it is installed, so what the rule is limited to is read from the stylesheet.
  describe("the band behind an installed app's clock", () => {
    /** Every media query and selector the band is drawn under, as "media | selector". */
    const drawnFor = () =>
      page.evaluate(() => {
        const found: string[] = [];
        const walk = (rules: CSSRuleList, media: string) => {
          for (const rule of rules) {
            if (rule instanceof CSSMediaRule) walk(rule.cssRules, rule.conditionText);
            else if (rule instanceof CSSStyleRule && rule.selectorText.endsWith("body::before")) found.push(`${media} | ${rule.selectorText}`);
          }
        };
        for (const sheet of document.styleSheets) walk(sheet.cssRules, "always");
        return found;
      });

    describe("in light", () => {
      beforeEach(() => open("light"));

      test("isn't drawn in a browser tab", async () => {
        expect(await page.evaluate(() => getComputedStyle(document.body, "::before").content)).toBe("none");
      });

      test("is only in the stylesheet for an installed app in the light theme", async () => {
        expect(await drawnFor()).toEqual(['(display-mode: standalone) | :root[data-theme="light"] body::before']);
      });
    });
  });

  describe("a Needs you tile under the mouse", () => {
    /** The tile's shadows once the hover has settled, as the browser computed them. */
    async function hoverShadow() {
      const tile = await hover("#needs .tile");
      return tile.evaluate((t) => getComputedStyle(t).boxShadow);
    }

    describe("in dark", () => {
      beforeEach(() => open("dark", DESKTOP, ONE_OF_EACH));

      test("casts a soft shadow in its state's colour", async () => {
        expect(await hoverShadow()).toMatch(/0px 10px 26px -14px/);
      });
    });

    describe("in light", () => {
      beforeEach(() => open("light", DESKTOP, ONE_OF_EACH));

      test("casts a soft shadow in its state's colour", async () => {
        expect(await hoverShadow()).toMatch(/0px 10px 26px -14px/);
      });

      test("keeps the shadow that lifts it off the paper", async () => {
        expect(await hoverShadow()).toMatch(/0px 1px 2px 0px/);
      });
    });
  });

  describe("in a browser that stops storing the choice, with Light already chosen on a dark device", () => {
    beforeEach(async () => {
      await open("dark");
      await choose("light");
      await page.evaluate(() => {
        Storage.prototype.setItem = () => {
          throw new DOMException("storage is full", "QuotaExceededError");
        };
      });
      await page.locator("#theme").click();
    });

    test("says it can't keep a theme, so it follows the system", async () => {
      expect(await page.locator("#toast").textContent()).toBe("This browser won't keep a theme, so it follows the system");
    });

    test("follows the system, as it said", async () => {
      expect(await theme()).toBe("dark");
    });

    test("says the button follows the system", async () => {
      expect(await label()).toBe("Theme: system");
    });

    test("forgets the choice it had, so a reload follows the system too", async () => {
      expect(await page.evaluate(() => localStorage.getItem("work-theme"))).toBeNull();
    });
  });

  describe("on a phone, 390px wide, with every header button showing", () => {
    for (const system of ["light", "dark"] as const) {
      describe(`in ${system}`, () => {
        beforeEach(() => open(system, PHONE));

        test("doesn't overflow the page sideways", async () => {
          expect(await overflow()).toBe(0);
        });

        test("keeps the name and the header's buttons on one line", async () => {
          const tops = await page.locator("#home, .conn").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top + e.getBoundingClientRect().height / 2)));
          expect(tops[1]).toBe(tops[0]!);
        });

        test("keeps the theme button inside the screen", async () => {
          const box = (await page.locator("#theme").boundingBox())!;
          expect(box.x + box.width).toBeLessThanOrEqual(PHONE.width);
        });

        test("gives the theme button a 44px area to hit, across", async () => {
          expect(await page.locator("#theme").evaluate((b) => parseFloat(getComputedStyle(b, "::before").width))).toBeGreaterThanOrEqual(44);
        });

        test("gives the theme button a 44px area to hit, down", async () => {
          expect(await page.locator("#theme").evaluate((b) => parseFloat(getComputedStyle(b, "::before").height))).toBeGreaterThanOrEqual(44);
        });
      });
    }
  });

  for (const viewport of [{ width: 820, height: 1180 }, { width: 1180, height: 820 }]) {
    describe(`on an iPad, ${viewport.width}px wide, in light`, () => {
      beforeEach(() => open("light", viewport));

      test("doesn't overflow the page sideways", async () => {
        expect(await overflow()).toBe(0);
      });
    });
  }

  // Under the mouse a pill or chip takes a stronger tint of its own colour, and is still written in that colour.
  describe("in light, under the mouse", () => {
    /** WCAG contrast of an element's text against its background as painted over `surface`, once its hover has settled. */
    async function hoveredContrast(selector: string, surface: string) {
      const target = await hover(selector);
      const [text, behind] = await target.evaluate((e, under) => {
        const style = getComputedStyle(e);
        const paint = (...layers: string[]) => {
          const ink = document.createElement("canvas").getContext("2d")!;
          for (const layer of layers) {
            ink.fillStyle = layer;
            ink.fillRect(0, 0, 1, 1);
          }
          return [...ink.getImageData(0, 0, 1, 1).data].slice(0, 3);
        };
        const paper = getComputedStyle(document.documentElement).getPropertyValue(under).trim();
        return [paint(style.color), paint(paper, style.backgroundColor)];
      }, surface);
      const [a, b] = [luminance(text!), luminance(behind!)];
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    }

    beforeEach(() => open("light", DESKTOP, ONE_OF_EACH));

    describe("with the CI red filter on", () => {
      beforeEach(() => page.locator(".counter", { hasText: "CI red" }).click());

      test("the pill that clears it reads at 4.5:1 or more", async () => {
        expect(await hoveredContrast("#needs-h .clear-filter", "--bg")).toBeGreaterThanOrEqual(4.5);
      });
    });

    describe("with the On reviewers filter on", () => {
      beforeEach(() => page.locator(".counter", { hasText: "On reviewers" }).click());

      test("the pill that clears it reads at 4.5:1 or more", async () => {
        expect(await hoveredContrast("#prs-h .clear-filter", "--bg")).toBeGreaterThanOrEqual(4.5);
      });
    });

    test("the Rerun failed chip reads at 4.5:1 or more", async () => {
      expect(await hoveredContrast("#prs .row-chip.rerun", "--card")).toBeGreaterThanOrEqual(4.5);
    });

    test("the Squash & merge chip reads at 4.5:1 or more", async () => {
      expect(await hoveredContrast("#prs .row-chip.merge", "--card")).toBeGreaterThanOrEqual(4.5);
    });

    // The first tap arms a chip: it fills with its colour, and the mouse is still on it.
    describe("with the Squash & merge chip armed", () => {
      beforeEach(() => page.locator("#prs .row-chip.merge").click());

      test("the chip reads at 4.5:1 or more", async () => {
        expect(await hoveredContrast("#prs .row-chip.merge.armed", "--card")).toBeGreaterThanOrEqual(4.5);
      });
    });

    describe("with the Retarget to main chip armed", () => {
      beforeEach(() => page.locator("#prs .row-chip.retarget").click());

      test("the chip reads at 4.5:1 or more", async () => {
        expect(await hoveredContrast("#prs .row-chip.retarget.armed", "--card")).toBeGreaterThanOrEqual(4.5);
      });
    });
  });

  describe("the light palette", () => {
    beforeEach(() => open("light"));

    // Each state shows as a rail, a dot and a badge on a card: 3:1 is what WCAG asks of such marks.
    for (const token of ["--st-needs", "--st-review", "--st-building", "--st-ready", "--st-blocked", "--st-held", "--st-done", "--st-critical", "--st-paused", "--hl-up", "--hl-down"]) {
      test(`${token} stands out from a card, at 3:1 or more`, async () => {
        expect(await contrast(`var(${token})`, "var(--card)")).toBeGreaterThanOrEqual(3);
      });
    }

    // The states written as text: a badge, a chip or a pill is its colour on a tint of the same colour.
    // --st-blocked isn't one (quiet badges are written in --ink-2), and nothing is written in --st-ready or the highlights.
    for (const token of ["--st-needs", "--st-review", "--st-building", "--st-held", "--st-done", "--st-critical", "--st-paused"]) {
      for (const surface of ["--card", "--bg"]) {
        test(`${token} reads as text on its own tint over ${surface}, at 4.5:1 or more`, async () => {
          expect(await contrast(`var(${token})`, tint(token, surface))).toBeGreaterThanOrEqual(4.5);
        });
      }
    }

    for (const token of ["--ink", "--ink-2", "--ink-3"]) {
      test(`${token} reads as text on a card, at 4.5:1 or more`, async () => {
        expect(await contrast(`var(${token})`, "var(--card)")).toBeGreaterThanOrEqual(4.5);
      });
    }

    test("--on-fill reads as text on the ink it sits on, at 4.5:1 or more", async () => {
      expect(await contrast("var(--on-fill)", "var(--ink)")).toBeGreaterThanOrEqual(4.5);
    });

    // An armed chip is filled with its tone, and written in --on-fill.
    for (const fill of ["--tone-you", "--tone-failing", "--tone-ready"]) {
      test(`--on-fill reads as text on a chip filled with ${fill}, at 4.5:1 or more`, async () => {
        expect(await contrast("var(--on-fill)", `var(${fill})`)).toBeGreaterThanOrEqual(4.5);
      });
    }

    test("gives every state its own colour", async () => {
      const states = ["--st-needs", "--st-review", "--st-building", "--st-ready", "--st-blocked", "--st-held", "--st-done", "--st-critical"];
      const colours = await Promise.all(states.map(async (token) => (await resolved(`var(${token})`)).join()));
      expect(new Set(colours).size).toBe(states.length);
    });

    test("writes the terminal in ink that reads on its well, at 4.5:1 or more", async () => {
      expect(await contrast("var(--ink)", "var(--well)")).toBeGreaterThanOrEqual(4.5);
    });
  });
});

// The Playwright and axe suite (SPEC §5.4), run by `npm run e2e` in compose.test.yaml's e2e
// service against the test stack. playwright.config.ts runs every test at a phone's viewport and
// a laptop's.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type APIRequestContext } from '@playwright/test';

const SITE_ORIGIN = env('SITE_ORIGIN');
const APP_ORIGIN = env('APP_ORIGIN');

/**
 * The page type @axe-core/playwright declares. It takes it from the top-level playwright-core,
 * which the lockfile resolves to a newer version than @playwright/test's own. It only calls page
 * methods that both versions share, and imports playwright-core for its types alone.
 */
type AxePage = ConstructorParameters<typeof AxeBuilder>[0]['page'];

/** The axe rule tags that every page is held to. */
const WCAG = ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'];
/** Each @font-face in site.css, as document.fonts.check takes it. */
const FONTS = ['400 16px Barlow', '600 16px Barlow', '700 16px "Barlow Condensed"'];

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name}: must be set; run the suite with npm run e2e`);
  return value;
}

/** Every URL that the site's sitemap.xml lists. */
async function sitemapUrls(request: APIRequestContext): Promise<string[]> {
  const response = await request.get('/sitemap.xml');
  expect(response.status()).toBe(200);
  const urls = [...(await response.text()).matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]!);
  expect(urls.length).toBeGreaterThan(0);
  return urls;
}

test('every page passes axe, loads only from the site, logs no errors, runs no script, and loads every font', async ({
  context,
  request,
}) => {
  for (const url of [...(await sitemapUrls(request)), `${SITE_ORIGIN}/404.html`]) {
    await test.step(url, async () => {
      const page = await context.newPage();
      const requests: string[] = [];
      const errors: string[] = [];
      page.on('request', (req) => requests.push(req.url()));
      page.on('console', (message) => {
        if (message.type() === 'error') errors.push(message.text());
      });
      page.on('pageerror', (error) => errors.push(error.message));

      expect.soft((await page.goto(url))?.status(), 'status').toBe(200);
      // Brings every lazy-loaded image into range, so its request is seen too.
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await page.waitForLoadState('networkidle');

      // Before axe, which the suite injects itself.
      const scripts = await page.evaluate(() => document.scripts.length);
      expect.soft(scripts, 'document.scripts.length').toBe(0);

      const fonts = await page.evaluate(async (specs) => {
        await document.fonts.ready;
        return {
          statuses: [...document.fonts].map((face) => face.status),
          failing: specs.filter((spec) => !document.fonts.check(spec)),
        };
      }, FONTS);
      // check() passes a family with no @font-face at all, so each face must also have loaded.
      expect.soft(fonts.statuses, 'each @font-face’s status').toEqual(FONTS.map(() => 'loaded'));
      expect.soft(fonts.failing, 'document.fonts.check').toEqual([]);

      const axe = await new AxeBuilder({ page: page as unknown as AxePage })
        .withTags(WCAG)
        .analyze();
      const violations = axe.violations.map(
        (violation) =>
          `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`,
      );
      expect.soft(violations, 'axe violations').toEqual([]);

      const offSite = requests.filter((request) => new URL(request).origin !== SITE_ORIGIN);
      expect.soft(offSite, 'requests to other origins').toEqual([]);
      expect.soft(errors, 'console errors').toEqual([]);
      await page.close();
    });
  }
});

test.describe('the landing page', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
  });

  test('the first Tab focuses the skip link, which moves focus to <main>', async ({ page }) => {
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('main')).toBeFocused();
  });

  test('Tab reaches every link in order, and each shows a visible focus outline', async ({
    page,
  }) => {
    const count = await page.locator('a[href]').count();
    const reached: number[] = [];
    for (let i = 0; i < count; i++) {
      await page.keyboard.press('Tab');
      const focus = await page.evaluate(() => {
        const element = document.activeElement;
        const style = element === null ? null : getComputedStyle(element);
        return {
          index: [...document.querySelectorAll('a[href]')].indexOf(element!),
          label: element?.textContent?.trim() ?? '',
          visible:
            style !== null && style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0,
        };
      });
      reached.push(focus.index);
      expect.soft(focus.visible, `a focus outline on "${focus.label}"`).toBe(true);
    }
    expect(reached).toEqual([...Array(count).keys()]);
  });

  test('Sign in links to the app origin, and Host your own to /host/', async ({ page }) => {
    const signIn = page.getByRole('link', { name: 'Sign in', exact: true });
    expect(await signIn.count()).toBeGreaterThan(0);
    for (const link of await signIn.all()) {
      await expect(link).toHaveAttribute('href', `${APP_ORIGIN}/`);
    }
    const hostYourOwn = page.getByRole('link', { name: 'Host your own', exact: true });
    expect(await hostYourOwn.count()).toBeGreaterThan(0);
    for (const link of await hostYourOwn.all()) {
      await expect(link).toHaveAttribute('href', '/host/');
    }
    await page.locator('.card').getByRole('link', { name: 'Host your own' }).click();
    await expect(page).toHaveURL(`${SITE_ORIGIN}/host/`);
  });

  test('every screenshot has loaded, at its declared aspect ratio', async ({ page }) => {
    const images = page.locator('.shots img');
    expect(await images.count()).toBeGreaterThan(0);
    for (const image of await images.all()) {
      await image.scrollIntoViewIfNeeded();
      await expect
        .poll(() => image.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth))
        .toBeGreaterThan(0);
      const { natural, declared } = await image.evaluate((img: HTMLImageElement) => ({
        natural: [img.naturalWidth, img.naturalHeight],
        declared: [Number(img.getAttribute('width')), Number(img.getAttribute('height'))],
      }));
      expect(natural[0]! * declared[1]!, `${natural} vs ${declared}`).toBe(
        natural[1]! * declared[0]!,
      );
    }
  });
});

test.describe('the docs', () => {
  for (const [from, to] of [
    ['/docs/user-guide/', '/docs/install/'],
    ['/docs/install/', '/docs/user-guide/'],
  ] as const) {
    test(`each link from ${from} into ${to} lands on the element with its id`, async ({ page }) => {
      await page.goto(from);
      const hrefs = await page
        .locator(`main a[href^="${to}#"]`)
        .evaluateAll((links) => [...new Set(links.map((link) => link.getAttribute('href')!))]);
      expect(hrefs.length).toBeGreaterThan(0);
      for (const href of hrefs) {
        await page.goto(from);
        await page.locator(`main a[href="${href}"]`).first().click();
        await expect(page).toHaveURL(`${SITE_ORIGIN}${href}`);
        const target = page.locator(`[id="${decodeURIComponent(href.split('#')[1]!)}"]`);
        await expect(target).toHaveCount(1);
        await expect(target).toBeInViewport();
      }
    });
  }
});

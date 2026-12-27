/**
 * Read-only click-through for the RU homepage connection flow.
 * Does not submit forms, create users, log in, pay, or send messages.
 */
import { test, expect, type APIRequestContext } from '@playwright/test';

async function expectStatusOk(
  request: APIRequestContext,
  origin: string,
  href: string,
  label: string,
) {
  if (!href || href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('tel:')) return;
  if (href.includes('://') && !href.startsWith(origin)) return;
  const path = href.replace(origin, '').split('#')[0];
  if (!path || path.startsWith('http')) return;
  const url = path.startsWith('/') ? `${origin}${path}` : `${origin}/${path}`;
  const response = await request.get(url, { timeout: 20_000 });
  expect(response.status(), `${label} (${href}) returned ${response.status()}`).toBeLessThan(400);
}

test.describe('RU homepage connection CTA click-through (read-only)', () => {
  test('one setup CTA, separate application and owner routes, header/nav/footer and location links', async ({
    page,
    request,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    const origin = (baseURL ?? 'https://staging.asi-global.ru').replace(/\/$/, '');

    const home = await page.goto('/ru', { waitUntil: 'domcontentloaded' });
    expect(home?.status() ?? 0).toBeLessThan(400);

    await expect(page.locator('#special-offer')).toBeVisible();
    const owner = 'https://app.asi-global.ru/login?redirect=%2Fdashboard';
    const header = page.locator('header');
    const menu = header.getByRole('button', { name: 'Открыть меню' });
    const mobile = await menu.isVisible();
    if (mobile) await menu.click();
    const ownerLink = header.getByRole('link', { name: 'Войти в кабинет', exact: true });
    await expect(ownerLink).toHaveCount(1);
    await expect(ownerLink).toBeVisible();
    await expect(ownerLink).toHaveAttribute('href', owner);
    await expect(header.locator('a[href^="https://app.asi-global.ru/owner"]')).toHaveCount(0);
    if (mobile) await header.getByRole('button', { name: 'Закрыть меню' }).click();

    const apply = page.getByRole('link', { name: 'Подключить первый объект', exact: true });
    await expect(page.locator('a[href="/ru/early-access"]')).toHaveCount(1);
    await expect(apply).toHaveAttribute('href', '/ru/early-access');
    await Promise.all([page.waitForURL(/\/ru\/early-access(?:[?#]|$)/), apply.click()]);

    await page.goto('/ru', { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('start-connection')).toHaveCount(1);
    const setup = page.locator('#pilot-form').getByTestId('start-connection');
    await expect(setup).toHaveAttribute('href', '/ru/connect');
    await expect(page.locator('a[href="/ru/connect"]')).toHaveCount(1);
    await Promise.all([page.waitForURL(/\/ru\/connect(?:[?#]|$)/), setup.click()]);
    expect((await page.goto('/ru/connect', { waitUntil: 'domcontentloaded' }))?.status() ?? 0).toBeLessThan(400);

    await page.goto('/ru', { waitUntil: 'domcontentloaded' });
    const footer = page.locator('footer');
    for (const label of ['Оферта', 'Политика конфиденциальности', 'Контакты']) {
      await expect(footer.getByRole('link', { name: label })).toBeVisible();
    }

    await page.goto('/ru/how-it-works', { waitUntil: 'domcontentloaded' });
    if (mobile) await menu.click();
    const journeyNav = header.getByRole('navigation', { name: mobile ? 'Мобильная навигация' : 'Основная навигация' });
    for (const label of ['Пилот', 'Как это работает', 'Оценка локации']) {
      const link = journeyNav.getByRole('link', { name: label });
      await expect(link).toBeVisible();
      const href = await link.getAttribute('href');
      expect(href).toBeTruthy();
      await expectStatusOk(request, origin, href!, `nav ${label}`);
    }

    const locationLink = journeyNav.getByRole('link', { name: /Оценка локации/i });
    await expect(locationLink).toBeVisible();
    await expect(locationLink).toHaveAttribute('href', '/ru/otchet-po-dohodnosti-obektov');
    await Promise.all([
      page.waitForURL(/\/ru\/otchet-po-dohodnosti-obektov/),
      locationLink.click(),
    ]);

    for (const path of [
      '/ru/otchet-po-dohodnosti-obektov',
      '/ru/location-analysis',
      '/ru/kak-my-ocenivaem-dohodnost-obektov',
      '/ru/location-report/sample',
      '/ru/location-report/sample/print',
      '/ru/early-access',
      '/ru/privacy',
      '/ru/offer',
      '/ru/contacts',
    ]) {
      expect(
        (await page.goto(path, { waitUntil: 'domcontentloaded' }))?.status() ?? 0,
        path,
      ).toBeLessThan(400);
    }

    await page.goto('/ru', { waitUntil: 'domcontentloaded' });
    const internalHrefs = await page.locator('a[href]').evaluateAll((anchors) =>
      anchors
        .map((a) => (a as HTMLAnchorElement).getAttribute('href') ?? '')
        .filter((href) => href.startsWith('/') && !href.startsWith('//')),
    );
    const unique = [...new Set(internalHrefs.map((href) => href.split('#')[0]).filter(Boolean))];
    for (const href of unique) {
      await expectStatusOk(request, origin, href, `homepage internal ${href}`);
    }
  });
});

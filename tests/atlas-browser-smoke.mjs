import { chromium } from 'playwright';

const url = process.env.ATLAS_URL || 'https://bigrooster32.github.io/BSPM-Global-Investigative-Atlas/';
const browserErrors = [];
const failedResponses = [];
const browser = await chromium.launch({
  headless: true,
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl']
});
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.on('pageerror', error => browserErrors.push(error.message));
  page.on('response', response => {
    if (response.status() >= 500 && /open-meteo|cesium|github\.io/i.test(response.url())) {
      failedResponses.push({ status: response.status(), url: response.url() });
    }
  });

  const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  if (!response || !response.ok()) throw new Error(`Atlas page returned HTTP ${response?.status() ?? 'no response'}`);

  await page.waitForSelector('#globe', { timeout: 30000 });
  await page.waitForFunction(() =>
    document.querySelectorAll('#globe canvas').length > 0 &&
    document.querySelector('#atlasLayerButtons button[data-layer="weather"]')
  , null, { timeout: 90000 });

  const canvasCount = await page.locator('#globe canvas').count();
  if (!canvasCount) throw new Error('Cesium globe canvas did not mount');

  // Prefer the stable ID, but fall back to the visible label for deployments
  // whose HTML optimizer or cached bundle omits the input ID.
  const overviewById = page.locator('#atlasGlobalEnvironment');
  const overview = await overviewById.count()
    ? overviewById
    : page.locator('label').filter({ hasText: 'Global overview · 42 samples' }).locator('input[type="checkbox"]');
  if (!(await overview.count())) throw new Error('Global 42-point overview control is not present in the live Atlas DOM');
  await overview.check();
  await page.locator('#atlasLayerButtons button[data-layer="weather"]').click();
  await page.waitForFunction(() => {
    const text = document.querySelector('#layerDetail')?.textContent || '';
    return !text.includes('Loading selected') && /weather.*usable weather samples/i.test(text);
  }, null, { timeout: 90000 });

  const weatherText = await page.locator('#layerDetail').innerText();
  const weatherMatch = weatherText.match(/(\d+)\/42 usable weather samples/i);
  if (!weatherMatch || Number(weatherMatch[1]) < 1) {
    throw new Error('Global weather overlay did not report usable 42-point sample coverage: ' + weatherText);
  }
  const weatherEntities = await page.evaluate(() =>
    document.querySelectorAll('#globe .cesium-widget canvas').length
  );

  await page.locator('#atlasLayerButtons button[data-layer="weather"]').click();
  await page.locator('#atlasLayerButtons button[data-layer="ocean"]').click();
  await page.waitForFunction(() => {
    const text = document.querySelector('#layerDetail')?.textContent || '';
    return !text.includes('Loading selected') && /ocean.*usable marine samples/i.test(text);
  }, null, { timeout: 90000 });

  const oceanText = await page.locator('#layerDetail').innerText();
  const oceanMatch = oceanText.match(/(\d+)\/42 usable marine samples/i);
  if (!oceanMatch || Number(oceanMatch[1]) < 1) {
    throw new Error('Global ocean overlay did not report usable 42-point sample coverage: ' + oceanText);
  }
  if (!/unavailable\/omitted/i.test(oceanText) && Number(oceanMatch[1]) !== 42) {
    throw new Error('Ocean overlay has missing samples but does not disclose unavailable/omitted values: ' + oceanText);
  }

  if (browserErrors.length) {
    throw new Error('Uncaught browser JavaScript errors: ' + browserErrors.join(' | '));
  }

  console.log(JSON.stringify({
    status: 'pass',
    url,
    httpStatus: response.status(),
    cesiumCanvasCount: canvasCount,
    weather: { usable: Number(weatherMatch[1]), requested: 42, summary: weatherText },
    ocean: { usable: Number(oceanMatch[1]), requested: 42, summary: oceanText },
    browserErrors,
    providerServerErrors: failedResponses
  }, null, 2));
} finally {
  await browser.close();
}

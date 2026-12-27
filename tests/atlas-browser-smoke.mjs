// Browser smoke suite: opens the Investigations workspace after reload before checking persisted notebook state.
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
  try {
    await page.waitForFunction(() =>
      document.querySelectorAll('#globe canvas').length > 0 &&
      document.querySelector('#atlasLayerButtons button[data-layer="weather"]')
    , null, { timeout: 90000 });
  } catch (error) {
    const bootDiagnostic = await page.evaluate(() => ({
      bootText: document.querySelector('#globeBoot')?.innerText || null,
      cesiumPresent: !!window.Cesium,
      cesiumReady: window.__atlasCesiumReady ?? null,
      fallbackStarted: window.__atlasCesiumFallbackStarted ?? false,
      globeChildren: document.querySelector('#globe')?.innerHTML.slice(0, 1600) || null,
      atlasFaults: window.__bspmAtlasFaults || [],
      webglEvents: window.__bspmWebGLContextEvents || [],
      scripts: [...document.scripts].filter(s => /cesium/i.test(s.src)).map(s => ({src:s.src,ready:s.readyState||null}))
    }));
    throw new Error('Cesium globe failed to mount. Diagnostic: ' + JSON.stringify({bootDiagnostic,browserErrors,cause:error.message}));
  }

  const canvasCount = await page.locator('#globe canvas').count();
  if (!canvasCount) throw new Error('Cesium globe canvas did not mount');

  // The specialist globe launcher lives inside the Globe workspace; open it before testing visibility or interaction.
  await page.evaluate(() => {
    document.querySelectorAll('main section').forEach(section => section.classList.add('hidden'));
    document.querySelector('#page-globe')?.classList.remove('hidden');
  });
  await page.waitForFunction(() => {
    const section = document.querySelector('#page-globe');
    const launcher = document.querySelector('#specialistGlobeHub');
    return !!section && !section.classList.contains('hidden') && !!launcher && launcher.getClientRects().length > 0;
  }, null, { timeout: 15000 });

  // Exercise all ten specialist globe workspaces before deeper layer checks.
  const specialistKeys = ['weather','ocean','hazards','satellite','earth','space','finance','defense','investigations','command'];
  const specialistButtons = await page.locator('#specialistGlobeHub [data-specialist-globe]').count();
  if (specialistButtons !== specialistKeys.length) throw new Error('Specialist globe network expected ten workspaces; found ' + specialistButtons);
  for (const key of specialistKeys) {
    await page.locator('#specialistGlobeHub [data-specialist-globe="' + key + '"]').evaluate(button => button.click());
    await page.waitForFunction(value => {
      const button = document.querySelector('#specialistGlobeHub [data-specialist-globe="' + value + '"]');
      return button?.getAttribute('aria-pressed') === 'true' && document.querySelector('#specialistGlobeStatus')?.textContent?.trim().length > 0;
    }, key, { timeout: 15000 });
  }
  const specialistGlobeState = await page.evaluate(() => ({
    selected: document.querySelector('#specialistGlobeHub [data-specialist-globe][aria-pressed="true"]')?.dataset.specialistGlobe || null,
    status: document.querySelector('#specialistGlobeStatus')?.textContent || null,
    description: document.querySelector('#specialistGlobeDescription')?.textContent || null
  }));
  if (specialistGlobeState.selected !== 'command') throw new Error('Earth Command did not restore as the selected specialist workspace');

  // Exercise the actual globe controls, not only their presence in the self-audit.
  const globeControls = await page.evaluate(() => ({
    satellite: !!document.querySelector('#satelliteView'),
    street: !!document.querySelector('#streetView'),
    topo: !!document.querySelector('#topoView'),
    view2d: !!document.querySelector('#view2d'),
    view3d: !!document.querySelector('#view3d'),
    terrain: !!document.querySelector('#terrainView')
  }));
  if (!globeControls.satellite || !globeControls.street || !globeControls.topo || !globeControls.view2d || !globeControls.view3d) {
    throw new Error('Globe is missing one or more basemap / 2D / 3D controls: ' + JSON.stringify(globeControls));
  }
  for (const [control, expected] of [['streetView','street'],['topoView','topo'],['satelliteView','satellite']]) {
    await page.evaluate(id => document.querySelector('#' + id)?.click(), control);
    await page.waitForFunction(value => window.__bspmSelectedBasemap === value, expected, { timeout: 15000 });
  }
  await page.evaluate(() => document.querySelector('#view2d')?.click());
  await page.waitForFunction(() => window.__atlasViewer?.scene?.mode === 2 || document.querySelector('#globe')?.__cesiumViewer?.scene?.mode === 2 || (typeof viewer !== 'undefined' && viewer?.scene?.mode === 2), null, { timeout: 20000 }).catch(async () => {
    const mode = await page.evaluate(() => typeof viewer !== 'undefined' ? viewer?.scene?.mode : null);
    if (mode !== 2) throw new Error('Globe did not transition into Cesium 2D mode; observed scene mode: ' + mode);
  });
  await page.evaluate(() => document.querySelector('#view3d')?.click());
  await page.waitForFunction(() => typeof viewer !== 'undefined' && viewer?.scene?.mode === 3, null, { timeout: 20000 });
  await page.evaluate(() => document.querySelector('#satelliteView')?.click());
  await page.waitForFunction(() => window.__bspmSelectedBasemap === 'satellite', null, { timeout: 15000 });
  const globeControlState = await page.evaluate(() => ({
    basemap: window.__bspmSelectedBasemap,
    sceneMode: typeof viewer !== 'undefined' ? viewer?.scene?.mode : null,
    imageryLayers: typeof viewer !== 'undefined' ? viewer?.imageryLayers?.length : 0,
    terrainControlPresent: !!document.querySelector('#terrainView')
  }));
  if (globeControlState.sceneMode !== 3 || globeControlState.imageryLayers < 2) {
    throw new Error('Globe did not return to 3D satellite mode after control exercise: ' + JSON.stringify(globeControlState));
  }

  // Terrain is requested automatically when Cesium initializes. Wait for that
  // request rather than clicking the toggle a second time (which could turn a
  // successfully connected provider back off and leave the test waiting forever).
  await page.waitForFunction(() => ['enabled','fallback'].includes(window.__bspmGlobeDiagnostics?.terrain?.state), null, { timeout: 45000 });
  const terrainState = await page.evaluate(() => ({
    ...window.__bspmGlobeDiagnostics.terrain,
    providerClass: typeof viewer !== 'undefined' ? viewer?.terrainProvider?.constructor?.name : null,
    pressed: document.querySelector('#terrainView')?.getAttribute('aria-pressed')
  }));
  if (!['enabled','fallback'].includes(terrainState.state)) throw new Error('Terrain did not reach a verified state: ' + JSON.stringify(terrainState));
  if (terrainState.state === 'fallback' && !/ellipsoid/i.test(terrainState.provider)) throw new Error('Terrain fallback is not identified as the WGS84 ellipsoid: ' + JSON.stringify(terrainState));

  if (terrainState.state === 'enabled') {
    // A second press must turn elevation off and restore the ellipsoid cleanly.
    await page.evaluate(() => document.querySelector('#terrainView')?.click());
    await page.waitForFunction(() => window.__bspmGlobeDiagnostics?.terrain?.state === 'disabled', null, { timeout: 15000 });
    const disabledTerrain = await page.evaluate(() => ({
      ...window.__bspmGlobeDiagnostics.terrain,
      providerClass: viewer?.terrainProvider?.constructor?.name,
      pressed: document.querySelector('#terrainView')?.getAttribute('aria-pressed'),
      depthTest: viewer?.scene?.globe?.depthTestAgainstTerrain
    }));
    if (disabledTerrain.pressed !== 'false' || !/WGS84 ellipsoid/i.test(disabledTerrain.provider || '') || disabledTerrain.depthTest) {
      throw new Error('Terrain toggle did not restore the WGS84 ellipsoid state: ' + JSON.stringify(disabledTerrain));
    }
    // Re-enable terrain so subsequent globe checks cover the elevated surface too.
    await page.evaluate(() => document.querySelector('#terrainView')?.click());
    await page.waitForFunction(() => ['enabled','fallback'].includes(window.__bspmGlobeDiagnostics?.terrain?.state), null, { timeout: 45000 });
  }

  // Buildings are opt-in and may be unavailable without provider access.
  await page.evaluate(() => document.querySelector('#buildingsView')?.click());
  await page.waitForFunction(() => ['enabled','unavailable'].includes(window.__bspmGlobeDiagnostics?.buildings?.state), null, { timeout: 45000 });
  let buildingsState = await page.evaluate(() => ({...window.__bspmGlobeDiagnostics.buildings,pressed:document.querySelector('#buildingsView')?.getAttribute('aria-pressed')}));
  if (!['enabled','unavailable'].includes(buildingsState.state)) throw new Error('3D buildings did not reach a verified state: ' + JSON.stringify(buildingsState));
  if (buildingsState.state === 'enabled') {
    await page.evaluate(() => document.querySelector('#buildingsView')?.click());
    await page.waitForFunction(() => window.__bspmGlobeDiagnostics?.buildings?.state === 'disabled', null, { timeout: 10000 });
    buildingsState = await page.evaluate(() => ({...window.__bspmGlobeDiagnostics.buildings,pressed:document.querySelector('#buildingsView')?.getAttribute('aria-pressed')}));
    if (buildingsState.state !== 'disabled' || buildingsState.pressed !== 'false') throw new Error('3D buildings toggle did not disable its layer: ' + JSON.stringify(buildingsState));
  }

  // Move away from home, then verify Reset restores the world overview.
  await page.evaluate(() => viewer.camera.setView({destination:Cesium.Cartesian3.fromDegrees(120,-25,2500000)}));
  await page.evaluate(() => document.querySelector('#resetView')?.click());
  await page.waitForFunction(() => !!window.__bspmGlobeDiagnostics?.camera?.lastResetAt && viewer.camera.positionCartographic.height > 10000000, null, { timeout: 20000 });
  // resetGlobeView records the request when the one-second camera flight
  // starts; allow the Cesium animation to finish before measuring its endpoint.
  await page.waitForTimeout(1400);
  const resetState = await page.evaluate(() => ({
    resetAt:window.__bspmGlobeDiagnostics.camera.lastResetAt,
    height:viewer.camera.positionCartographic.height,
    longitude:Cesium.Math.toDegrees(viewer.camera.positionCartographic.longitude),
    latitude:Cesium.Math.toDegrees(viewer.camera.positionCartographic.latitude),
    mode:viewer.scene.mode
  }));
  if (resetState.mode !== 3 || resetState.height < 10000000 || Math.abs(resetState.longitude + 35) > 15 || Math.abs(resetState.latitude - 25) > 12) {
    throw new Error('Globe reset did not restore the expected global overview: ' + JSON.stringify(resetState));
  }

  // Exercise narrow-screen layout and verify controls remain reachable without horizontal overflow.
  await page.setViewportSize({width:390,height:844});
  await page.waitForTimeout(500);
  const mobileState = await page.evaluate(() => ({
    viewport:innerWidth,
    documentWidth:document.documentElement.scrollWidth,
    globeWidth:document.querySelector('#globe')?.getBoundingClientRect().width,
    terrainVisible:!!document.querySelector('#terrainView') && getComputedStyle(document.querySelector('#terrainView')).display!=='none',
    resetVisible:!!document.querySelector('#resetView') && getComputedStyle(document.querySelector('#resetView')).display!=='none'
  }));
  if (mobileState.documentWidth > mobileState.viewport + 2 || mobileState.globeWidth < 250 || !mobileState.terrainVisible || !mobileState.resetVisible) {
    throw new Error('Mobile globe layout overflowed or hid essential controls: ' + JSON.stringify(mobileState));
  }
  await page.setViewportSize({width:1440,height:1000});

  // The redesigned Atlas keeps layer controls in a closed floating console.
  // Open it before interacting with weather/ocean controls.
  await page.locator('[data-atlas-layers]').click();
  await page.waitForFunction(() => document.querySelector('#atlasLayerConsole')?.classList.contains('open'), null, { timeout: 10000 });

  // Inspect the live overview control by stable ID first; retain diagnostics
  // if the deployed markup differs from the source HTML.
  const overview = page.locator('#atlasGlobalEnvironment');
  if (await overview.count() !== 1) {
    const diagnostics = await page.evaluate(() => ({
      title: document.title,
      bodyText: document.body.innerText.slice(0, 5000),
      layerButtons: document.querySelector('#atlasLayerButtons')?.innerHTML || null,
      inputs: [...document.querySelectorAll('input')].map(input => ({id:input.id,type:input.type,outer:input.outerHTML})),
      labels: [...document.querySelectorAll('label')].map(label => label.innerText).slice(0,80)
    }));
    throw new Error('Global overview control missing from live DOM: ' + JSON.stringify(diagnostics));
  }
  const overviewLabel = page.locator('label').filter({ hasText: /Global overview.*42 samples/ }).first();
  if (await overviewLabel.count() !== 1) throw new Error('Global overview label is not present or is ambiguous');
  await page.evaluate(() => {
    const input = document.querySelector('#atlasGlobalEnvironment');
    if (!input) throw new Error('Global overview checkbox disappeared before activation');
    input.click();
  });
  await page.waitForFunction(() => document.querySelector('#atlasGlobalEnvironment')?.checked === true, null, { timeout: 10000 });
  await page.evaluate(() => document.querySelector('#atlasLayerButtons button[data-layer="weather"]')?.click());
  try {
    await page.waitForFunction(() => {
      const text = document.querySelector('#layerDetail')?.textContent || '';
      return !text.includes('Loading selected') && (/weather.*usable weather samples/i.test(text) || /weather overlay unavailable/i.test(text));
    }, null, { timeout: 90000 });
  } catch (error) {
    const diagnostic = await page.evaluate(() => ({
      layerDetail: document.querySelector('#layerDetail')?.innerText || null,
      layerStatus: document.querySelector('#layerStatus')?.innerText || null,
      weatherButton: document.querySelector('#atlasLayerButtons button[data-layer="weather"]')?.outerHTML || null,
      weatherActive: document.querySelector('#atlasLayerButtons button[data-layer="weather"]')?.className || null,
      overviewChecked: document.querySelector('#atlasGlobalEnvironment')?.checked ?? null,
      reliability: document.querySelector('#layerReliability')?.innerText || null,
      feedHealth: document.querySelector('#liveFeedHealthDetails')?.innerText || null
    }));
    throw new Error('Weather overlay did not reach its expected summary. Browser diagnostic: ' + JSON.stringify(diagnostic) + '; cause: ' + error.message);
  }

  const weatherText = await page.locator('#layerDetail').innerText();
  const weatherMatch = weatherText.match(/(\d+)\/42 usable weather samples/i);
  if (!weatherMatch || Number(weatherMatch[1]) < 1) {
    throw new Error('Global weather overlay did not report usable 42-point sample coverage: ' + weatherText);
  }
  const weatherEntities = await page.evaluate(() =>
    document.querySelectorAll('#globe .cesium-widget canvas').length
  );

  await page.evaluate(() => document.querySelector('#atlasLayerButtons button[data-layer="weather"]')?.click());
  await page.evaluate(() => document.querySelector('#atlasLayerButtons button[data-layer="ocean"]')?.click());
  try {
    await page.waitForFunction(() => {
      const text = document.querySelector('#layerDetail')?.textContent || '';
      return !text.includes('Loading selected') && /ocean.*usable marine samples/i.test(text);
    }, null, { timeout: 90000 });
  } catch (error) {
    const diagnostic = await page.evaluate(() => ({
      layerDetail: document.querySelector('#layerDetail')?.innerText || null,
      layerStatus: document.querySelector('#layerStatus')?.innerText || null,
      oceanButton: document.querySelector('#atlasLayerButtons button[data-layer="ocean"]')?.outerHTML || null,
      oceanActive: document.querySelector('#atlasLayerButtons button[data-layer="ocean"]')?.className || null,
      overviewChecked: document.querySelector('#atlasGlobalEnvironment')?.checked ?? null,
      reliability: document.querySelector('#layerReliability')?.innerText || null,
      feedHealth: document.querySelector('#liveFeedHealthDetails')?.innerText || null
    }));
    throw new Error('Ocean overlay did not reach its expected summary. Browser diagnostic: ' + JSON.stringify(diagnostic) + '; cause: ' + error.message);
  }

  const oceanText = await page.locator('#layerDetail').innerText();
  const oceanMatch = oceanText.match(/(\d+)\/42 usable marine samples/i);
  if (!oceanMatch || Number(oceanMatch[1]) < 1) {
    throw new Error('Global ocean overlay did not report usable 42-point sample coverage: ' + oceanText);
  }
  if (!/unavailable\/omitted/i.test(oceanText) && Number(oceanMatch[1]) !== 42) {
    throw new Error('Ocean overlay has missing samples but does not disclose unavailable/omitted values: ' + oceanText);
  }

  // Exercise the public civil crewed-station orbital layer end-to-end.
  // This checks real SGP4 propagation and globe entities, not merely a panel label.
  await page.evaluate(() => document.querySelector('button[data-page="globe"]')?.click());
  await page.waitForFunction(() => !document.querySelector('#page-globe')?.classList.contains('hidden'), null, { timeout: 15000 });
  const layerConsoleOpen = await page.evaluate(() => document.querySelector('#atlasLayerConsole')?.classList.contains('open'));
  if (!layerConsoleOpen) await page.locator('[data-atlas-layers]').click();
  await page.waitForFunction(() => document.querySelector('#atlasLayerConsole')?.classList.contains('open'), null, { timeout: 10000 });
  await page.evaluate(async () => {
    if (!activeAtlasLayers.has('space')) await activateAtlasLayer('space');
    else await renderPublicSpaceStations(atlasRenderVersion);
  });
  // Capture globe entities before navigating away from the Cesium view; the
  // destination workspace may hide or reinitialize the globe.
  await page.waitForFunction(() => {
    const status = document.querySelector('#spaceOrbitStatus')?.textContent || '';
    return /public station\/crew-vehicle positions/.test(status) || /Public station tracking unavailable/.test(status);
  }, null, { timeout: 60000 });
  const orbitalStatus = await page.locator('#spaceOrbitStatus').innerText();
  const orbitalEntities = await page.evaluate(() => typeof viewer !== 'undefined'
    ? viewer.entities.values.filter(entity => String(entity.id || '').startsWith('atlas-space-station-')).length
    : 0);
  await page.evaluate(() => document.querySelector('button[data-page="space"]')?.click());
  const orbitalRows = await page.locator('#spaceOrbitList .item').count();
  if (!/public station\/crew-vehicle positions/.test(orbitalStatus) || orbitalRows < 1 || orbitalEntities < 1) {
    throw new Error('Public orbital layer did not produce live propagated civil station positions and globe entities: ' + JSON.stringify({orbitalStatus,orbitalRows,orbitalEntities}));
  }
  if (!/TLE set retrieved/.test(orbitalStatus) || !/CelesTrak/.test(orbitalStatus)) {
    throw new Error('Orbital layer omitted TLE retrieval timestamp or source attribution: ' + orbitalStatus);
  }

  // Verify the finance workspace's official Federal Reserve and USAspending
  // datasets render in the live browser, not merely that their panels exist.
  // Exercise the real Finance navigation button, including its layer activation path.
  await page.evaluate(() => {
    document.querySelector('#nav button[data-page="money"]')?.click();
    // Exercise the same workspace transition directly as a deterministic fallback
    // for browser harnesses where a synthetic click is intercepted by the page shell.
    if (typeof window.page === 'function') window.page('money');
  });
  await page.waitForFunction(() => {
    const panel = document.querySelector('#page-money');
    return panel && !panel.classList.contains('hidden') &&
      document.querySelector('#nav button[data-page="money"]')?.getAttribute('aria-current') === 'page';
  }, null, { timeout: 15000 });
  try {
    await page.waitForFunction(() => /Loaded \d+ official tables/i.test(document.querySelector('#fedZ1Status')?.textContent || ''), null, { timeout: 90000 });
  } catch (error) {
    throw new Error('Finance workspace did not load the official Federal Reserve Z.1 tables: ' + (document.querySelector('#fedZ1Status')?.innerText || error.message));
  }
  const fedStatus = await page.locator('#fedZ1Status').innerText();
  const fedTableCount = await page.locator('#fedZ1Table option').count();
  const fedRows = await page.locator('#fedZ1Results tbody tr').count();
  if (fedTableCount < 1 || fedRows < 1) throw new Error('Federal Reserve Z.1 explorer loaded no selectable tables or result rows');
  try {
    await page.waitForFunction(() => /Historical period \d{4}-\d{2}-\d{2}/i.test(document.querySelector('#usaHistoricalStatus')?.textContent || ''), null, { timeout: 30000 });
  } catch (error) {
    throw new Error('Historical USAspending reconciliation did not load: ' + (document.querySelector('#usaHistoricalStatus')?.innerText || error.message));
  }
  const usaStatus = await page.locator('#usaHistoricalStatus').innerText();
  const usaRows = await page.locator('#usaHistoricalReconciliationRows tr').count();
  if (!usaRows) throw new Error('Historical USAspending reconciliation rendered no comparison rows');

  // Verify SEC issuer matching, award/filing chronology, and disclosed
  // parent-subsidiary research datasets in the live browser.
  try {
    await page.waitForFunction(() => /award records scanned.*name-match candidates/i.test(document.querySelector('#awardSecCrosswalkStatus')?.textContent || ''), null, { timeout: 90000 });
    await page.waitForFunction(() => /dated events.*SEC filing records/i.test(document.querySelector('#awardSecTimelineStatus')?.textContent || ''), null, { timeout: 30000 });
    await page.waitForFunction(() => /issuers examined.*disclosed subsidiary rows/i.test(document.querySelector('#secSubsidiaryStatus')?.textContent || ''), null, { timeout: 30000 });
  } catch (error) {
    throw new Error('Published SEC award/filing research datasets did not load: ' + JSON.stringify(await page.evaluate(() => ({
      crosswalk: document.querySelector('#awardSecCrosswalkStatus')?.innerText || null,
      timeline: document.querySelector('#awardSecTimelineStatus')?.innerText || null,
      subsidiaries: document.querySelector('#secSubsidiaryStatus')?.innerText || null
    }))) + '; cause: ' + error.message);
  }
  const secCrosswalkStatus = await page.locator('#awardSecCrosswalkStatus').innerText();
  const secTimelineStatus = await page.locator('#awardSecTimelineStatus').innerText();
  const secSubsidiaryStatus = await page.locator('#secSubsidiaryStatus').innerText();
  const secCandidateRows = await page.locator('#awardSecCrosswalkResults .item').count();
  const secTimelineRows = await page.locator('#awardSecTimelineRows .item').count();
  const secRelationshipRows = await page.locator('#secSubsidiaryRows .item').count();
  if (!/\d+ award records scanned/.test(secCrosswalkStatus) || !/\d+ dated events/.test(secTimelineStatus) || !/\d+ issuers examined/.test(secSubsidiaryStatus)) {
    throw new Error('SEC research panels rendered incomplete dataset summaries');
  }
  // Exercise the official SEC issuer directory search without adding an issuer
  // to the local registry or creating any investigation/evidence records.
  await page.locator('#secLinkName').fill('LOCKHEED MARTIN');
  await page.evaluate(() => {
    const button = document.querySelector('#secLinkSearch');
    button?.scrollIntoView({block:'center',behavior:'instant'});
    button?.click();
  });
  await page.waitForFunction(() => /SEC issuer directory entries loaded/i.test(document.querySelector('#secLinkStatus')?.textContent || ''), null, { timeout: 30000 });
  const secDirectoryStatus = await page.locator('#secLinkStatus').innerText();
  const secDirectoryResults = await page.locator('#secLinkResults .item').count();
  if (secDirectoryResults < 1) throw new Error('SEC issuer directory search returned no visible candidates for LOCKHEED MARTIN');

  // Confirm investigation and evidence workspaces expose their record forms
  // without writing anything into the browser's local research archive.
  // Exercise the actual Investigations navigation button before checking its form.
  await page.evaluate(() => document.querySelector('#nav button[data-page="investigations"]')?.click());
  await page.waitForFunction(() => {
    const panel = document.querySelector('#page-investigations');
    return panel && !panel.classList.contains('hidden') && document.querySelector('#nav button[data-page="investigations"]')?.getAttribute('aria-current') === 'page';
  }, null, { timeout: 15000 });
  await page.evaluate(() => { if (typeof window.page === 'function') window.page('investigations'); });
  await page.waitForFunction(() => {
    const panel = document.querySelector('#page-investigations');
    return panel && !panel.classList.contains('hidden');
  }, null, { timeout: 15000 });
  const investigationControls = await page.evaluate(() => ({
    caseTitle: !!document.querySelector('#caseTitle'),
    caseEntities: !!document.querySelector('#caseEntities'),
    caseSave: !!document.querySelector('#caseSave'),
    notebookTitle: !!document.querySelector('#notebookTitle'),
    notebookBody: !!document.querySelector('#notebookBody'),
    notebookSave: !!document.querySelector('#notebookSave'),
    notebookList: !!document.querySelector('#notebookList'),
    notebookExport: !!document.querySelector('#notebookExport'),
    notebookCsv: !!document.querySelector('#notebookCsv'),
    notebookImport: !!document.querySelector('#notebookImport'),
    notebookStatus: !!document.querySelector('#notebookStatus')
  }));
  if (!investigationControls.caseTitle || !investigationControls.caseSave) throw new Error('Investigation case workspace is missing its core create controls');
  if (!investigationControls.notebookTitle || !investigationControls.notebookBody || !investigationControls.notebookSave || !investigationControls.notebookList || !investigationControls.notebookExport || !investigationControls.notebookCsv || !investigationControls.notebookImport) {
    throw new Error('Research notebook is missing one or more create, list, import or export controls');
  }

  // Exercise a real notebook write/read cycle with a uniquely marked test
  // entry, then remove only that entry. This verifies local persistence
  // without retaining test data or changing any pre-existing user records.
  const notebookMarker = 'ATLAS-SMOKE-' + Date.now();
  await page.locator('#notebookTitle').fill(notebookMarker);
  await page.locator('#notebookBody').fill('Browser smoke test: local save and reload persistence verification.');
  await page.locator('#notebookTags').fill('automated-test');
  await page.locator('#notebookSave').click();
  await page.waitForFunction(marker => {
    const list = document.querySelector('#notebookList')?.innerText || '';
    const status = document.querySelector('#notebookStatus')?.innerText || '';
    return list.includes(marker) && /Saved locally/i.test(status);
  }, notebookMarker, { timeout: 10000 });
  const notebookStored = await page.evaluate(marker => {
    const entries = JSON.parse(localStorage.getItem('bspm_research_notebook_v1') || '[]');
    return entries.some(entry => entry.title === marker && entry.body.includes('local save and reload'));
  }, notebookMarker);
  if (!notebookStored) throw new Error('Research notebook entry did not persist to its local browser store');
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
  // The Atlas restores to its default globe view after reload. Reopen the
  // investigation workspace before waiting for its notebook list to be visible.
  await page.waitForSelector('button[data-page="investigations"]', { timeout: 30000 });
  await page.evaluate(() => document.querySelector('button[data-page="investigations"]')?.click());
  await page.waitForFunction(() => {
    const panel = document.querySelector('#page-investigations');
    return panel && !panel.classList.contains('hidden');
  }, null, { timeout: 15000 });
  await page.waitForSelector('#notebookList', { state: 'visible', timeout: 30000 });
  await page.waitForFunction(marker => (document.querySelector('#notebookList')?.innerText || '').includes(marker), notebookMarker, { timeout: 15000 });
  const testNote = page.locator('#notebookList .item').filter({ hasText: notebookMarker });
  page.once('dialog', dialog => dialog.accept());
  await testNote.locator('[data-notebook-delete]').click();
  await page.waitForFunction(marker => {
    const entries = JSON.parse(localStorage.getItem('bspm_research_notebook_v1') || '[]');
    return !entries.some(entry => entry.title === marker);
  }, notebookMarker, { timeout: 10000 });
  const notebook = { controls: investigationControls, saveReadReloadDelete: true };
  await page.evaluate(() => document.querySelector('button[data-page="evidence"]')?.click());
  await page.waitForFunction(() => {
    const panel = document.querySelector('#page-evidence');
    return panel && !panel.classList.contains('hidden');
  }, null, { timeout: 15000 });
  const evidenceControls = await page.evaluate(() => ({
    title: !!document.querySelector('#eTitle'),
    source: !!document.querySelector('#eSource'),
    notes: !!document.querySelector('#eNotes'),
    save: !!document.querySelector('#saveEvidence'),
    exportJson: !!document.querySelector('#exportEvidence'),
    exportCsv: !!document.querySelector('#exportCsv')
  }));
  const evidenceChainIndex = await page.evaluate(() => ({present:!!document.querySelector('#srcEvidenceChains'),text:document.querySelector('#srcEvidenceChains')?.innerText||''}));
  if (!evidenceChainIndex.present) throw new Error('Traceable case-to-claim-to-source evidence-chain index is missing');
  if (!evidenceControls.title || !evidenceControls.source || !evidenceControls.save || !evidenceControls.exportJson) {
    throw new Error('Evidence ledger is missing core source-entry or export controls');
  }

  // Verify the new UN Comtrade trade-partner intelligence snapshot and filters.
  await page.evaluate(() => document.querySelector('button[data-page="military"]')?.click());
  await page.waitForFunction(() => {
    const panel = document.querySelector('#page-military');
    return panel && !panel.classList.contains('hidden');
  }, null, { timeout: 15000 });
  try {
    await page.waitForFunction(() => /matching partner-level records.*total records loaded/i.test(document.querySelector('#tradeStatus')?.textContent || ''), null, { timeout: 30000 });
  } catch (error) {
    throw new Error('UN Comtrade trade snapshot did not load: ' + (document.querySelector('#tradeStatus')?.innerText || error.message));
  }
  const tradeStatus = await page.locator('#tradeStatus').innerText();
  const tradeCoverage = await page.locator('#tradeCoverage').innerText();
  const tradeRows = await page.locator('#tradeResults tbody tr').count();
  const tradeReporterOptions = await page.locator('#tradeReporter option').count();
  if (tradeRows < 1 || tradeReporterOptions < 2 || !/selected reporting economies/.test(tradeCoverage)) {
    throw new Error('Trade explorer did not render partner-level records and country filters');
  }

  // Verify the strategic commodity chapter snapshot and interactive filters.
  try {
    await page.waitForFunction(() => /matching commodity-partner records.*total records loaded/i.test(document.querySelector('#commodityStatus')?.textContent || ''), null, { timeout: 90000 });
  } catch (error) {
    throw new Error('UN Comtrade strategic commodity snapshot did not load: ' + (document.querySelector('#commodityStatus')?.innerText || error.message));
  }
  const commodityStatus = await page.locator('#commodityStatus').innerText();
  const commodityCoverage = await page.locator('#commodityCoverage').innerText();
  const commodityRows = await page.locator('#commodityResults tbody tr').count();
  const commodityReporterOptions = await page.locator('#commodityReporter option').count();
  const commodityChapterOptions = await page.locator('#commodityChapter option').count();
  if (commodityRows < 1 || commodityReporterOptions < 2 || commodityChapterOptions < 2 || !/HS chapters/.test(commodityCoverage)) {
    throw new Error('Strategic commodity explorer did not render commodity partner records and filters');
  }
  await page.locator('#commodityChapter').selectOption('27');
  await page.waitForFunction(() => /matching commodity-partner records/i.test(document.querySelector('#commodityStatus')?.textContent || ''), null, { timeout: 10000 });
  const energyCommodityStatus = await page.locator('#commodityStatus').innerText();
  if (!/matching commodity-partner records/.test(energyCommodityStatus)) throw new Error('Strategic commodity chapter filter did not update results');

  if (browserErrors.length) {
    throw new Error('Uncaught browser JavaScript errors: ' + browserErrors.join(' | '));
  }

  console.log(JSON.stringify({
    status: 'pass',
    url,
    httpStatus: response.status(),
    cesiumCanvasCount: canvasCount,
    specialistGlobes: specialistGlobeState,
    weather: { usable: Number(weatherMatch[1]), requested: 42, summary: weatherText },
    ocean: { usable: Number(oceanMatch[1]), requested: 42, summary: oceanText },
    finance: { federalReserve: fedStatus, selectableTables: fedTableCount, resultRows: fedRows, usaSpending: usaStatus, reconciliationRows: usaRows },
    corporateResearch: { crosswalk: secCrosswalkStatus, candidatesRendered: secCandidateRows, timeline: secTimelineStatus, timelineRows: secTimelineRows, subsidiaries: secSubsidiaryStatus, relationshipRows: secRelationshipRows, issuerSearch: secDirectoryStatus, issuerSearchResults: secDirectoryResults },
    investigativeWorkspace: { notebook, controls: investigationControls, evidence: evidenceControls },
    evidenceChainIndex,
    tradeIntelligence: { status: tradeStatus, coverage: tradeCoverage, rows: tradeRows, reporterOptions: tradeReporterOptions },
    strategicCommodities: { status: commodityStatus, coverage: commodityCoverage, rows: commodityRows, reporterOptions: commodityReporterOptions, chapterOptions: commodityChapterOptions, filteredEnergyStatus: energyCommodityStatus },
    browserErrors,
    providerServerErrors: failedResponses
  }, null, 2));
} finally {
  await browser.close();
}

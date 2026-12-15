import { performance } from 'node:perf_hooks';
import { getCliSeed } from './pbt-engine.mjs';
import { runMarkdownAndFrontendProperties } from './prop-markdown-and-frontend.mjs';
import { runRegionAnnotationProperties } from './prop-region-annotations.mjs';
import { runSecurityAndPathProperties } from './prop-security-and-paths.mjs';
import { runTranscriptAndWorkspaceProperties } from './prop-transcript-and-workspace.mjs';
import { runUpdaterAndPrefsProperties } from './prop-updater-and-prefs.mjs';

export async function runAllPropertySuites(baseSeed = getCliSeed()) {
  const t0 = performance.now();
  const summaries = [
    await runSecurityAndPathProperties(baseSeed),
    await runUpdaterAndPrefsProperties(baseSeed + 101),
    await runMarkdownAndFrontendProperties(baseSeed + 202),
    await runTranscriptAndWorkspaceProperties(baseSeed + 303),
    await runRegionAnnotationProperties(baseSeed + 404),
  ];
  const wallMs = performance.now() - t0;
  const totalProps = summaries.reduce((s, x) => s + x.properties, 0);
  const totalRuns = summaries.reduce((s, x) => s + x.totalRuns, 0);
  return { seed: baseSeed, wallMs, totalProps, totalRuns, summaries };
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'));
if (isMain) {
  const report = await runAllPropertySuites();
  for (const s of report.summaries) {
    const rate = Math.round((s.totalRuns / Math.max(s.totalMs, 0.01)) * 1000);
    console.log(
      `[pbt] ${s.suiteName}: ${s.properties} properties, ${s.totalRuns} cases in ${s.totalMs.toFixed(1)} ms (${rate} cases/s)`
    );
  }
  const overallRate = Math.round((report.totalRuns / Math.max(report.wallMs, 0.01)) * 1000);
  console.log(
    `[pbt] ALL PASSED: ${report.totalProps} properties, ${report.totalRuns} cases in ${report.wallMs.toFixed(1)} ms (${overallRate} cases/s, seed=${report.seed})`
  );
}

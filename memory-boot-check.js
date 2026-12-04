(function (global) {
  'use strict';

  function ensureMemoryBoot() {
    let autolinkStatus = null;
    if (global.GC_MEMORY_AUTOLINK && typeof global.GC_MEMORY_AUTOLINK.initAutoLink === 'function') {
      try {
        autolinkStatus = global.GC_MEMORY_AUTOLINK.initAutoLink();
      } catch (err) {
        autolinkStatus = { ok: false, error: err && err.message ? err.message : String(err) };
      }
    }

    const readiness = global.GC_MEMORY_RECALL_DIGEST && typeof global.GC_MEMORY_RECALL_DIGEST.getMemoryReadiness === 'function'
      ? global.GC_MEMORY_RECALL_DIGEST.getMemoryReadiness()
      : { ok: false, ready: 0, total: 5 };

    return {
      ok: Boolean(readiness.ok),
      bootedAt: new Date().toISOString(),
      readiness,
      autolinkStatus
    };
  }

  function runFullMemoryCheck(orgId = null, includeSuite = true) {
    const boot = ensureMemoryBoot();

    const digest = global.GC_MEMORY_RECALL_DIGEST && typeof global.GC_MEMORY_RECALL_DIGEST.buildOrgMemoryDigest === 'function'
      ? global.GC_MEMORY_RECALL_DIGEST.buildOrgMemoryDigest(orgId)
      : { ok: false };

    let suiteResult = null;
    if (includeSuite && global.GC_MEMORY_TESTS && typeof global.GC_MEMORY_TESTS.runMemorySuite === 'function') {
      suiteResult = global.GC_MEMORY_TESTS.runMemorySuite();
    }

    const passedSuite = suiteResult ? Boolean(suiteResult.ok) : true;

    return {
      ok: Boolean(boot.ok) && passedSuite,
      checkedAt: new Date().toISOString(),
      boot,
      digest,
      suiteResult
    };
  }

  ensureMemoryBoot();

  global.GC_MEMORY_BOOT_CHECK = {
    ensureMemoryBoot,
    runFullMemoryCheck
  };
})(window);

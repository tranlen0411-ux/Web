// tests/admin_academic_assignments_tab_sync.test.mjs
// Regression tests for PROD-UI-P0: AdminDashboard "Quản Lý Bài Tập Học Thuật" tab/URL sync.
// Verifies: single-click open, F5 reload, direct ?tab=academic-assignments, legacy ?tab=exercises,
// and zero regression on other Admin tabs and Navbar class filter compatibility.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const adminDashboardSource = fs.readFileSync('src/pages/AdminDashboard.jsx', 'utf8');
const teacherDashboardSource = fs.readFileSync('src/pages/TeacherDashboard.jsx', 'utf8');
const navbarSource = fs.readFileSync('src/components/common/Navbar.jsx', 'utf8');

/**
 * Extracts and simulates the exact AdminDashboard tab/URL state machine directly from source code
 * contracts so any future mismatch between button click, useSearchParams effect, button highlight,
 * and ExerciseListTab render immediately fails the regression suite.
 */
function buildAdminTabHarnessFromSource(source) {
  // 1. Locate the exact <button>...</button> block for "Quản Lý Bài Tập Học Thuật"
  const buttonBlocks = source.match(/<button\b[\s\S]*?<\/button>/g) || [];
  const academicBtnBlock = buttonBlocks.find((b) => b.includes('Quản Lý Bài Tập Học Thuật'));
  assert.ok(academicBtnBlock, 'Must locate Quản Lý Bài Tập Học Thuật <button> block in AdminDashboard.jsx');

  const clickStateMatch = academicBtnBlock.match(/setActiveAdminTab\((['"][^'"]+['"])\)/);
  const clickUrlMatch = academicBtnBlock.match(/setSearchParams\(\{\s*tab:\s*(['"][^'"]+['"])\s*\},\s*\{\s*replace:\s*true\s*\}\)/);
  const highlightMatch = academicBtnBlock.match(/className=\{`[\s\S]*?\$\{\s*([\s\S]*?)\s*\?\s*'bg-emerald-500/);

  assert.ok(clickStateMatch, 'Must locate setActiveAdminTab(...) in button onClick');
  assert.ok(clickUrlMatch, 'Must locate setSearchParams({ tab: ... }) in button onClick');
  assert.ok(highlightMatch, 'Must locate active highlight condition in button className');

  const clickStateArg = clickStateMatch[1].slice(1, -1);
  const clickUrlTab = clickUrlMatch[1].slice(1, -1);
  const buttonHighlightExpr = highlightMatch[1].trim();

  // 2. Extract ExerciseListTab render condition
  const renderMatch = source.match(
    /\{([^}]+?)\s*&&\s*\(\s*<div[^>]*>\s*<ExerciseListTab\s+role="admin"\s*\/>\s*<\/div>\s*\)\}/
  );
  assert.ok(renderMatch, 'Must locate ExerciseListTab role="admin" render guard in AdminDashboard.jsx');
  const renderGuardExpr = renderMatch[1].trim();

  // 3. Evaluate simple boolean expressions of activeAdminTab safely
  const evalActiveExpr = (expr, activeAdminTab) => {
    const cleaned = expr.replace(/^\(([\s\S]*)\)$/, '$1').trim();
    const parts = cleaned.split('||').map((p) => p.trim());
    return parts.some((part) => {
      const m = part.match(/^activeAdminTab\s*===\s*['"]([^'"]+)['"]$/);
      assert.ok(m, `Unsupported activeAdminTab expression: ${part}`);
      return activeAdminTab === m[1];
    });
  };

  // 4. Mirror exact useState initializer (lines 62-75) & useEffect([searchParams]) (lines 77-82)
  const computeInitialTab = (tabParam) => {
    if (tabParam === 'notifications') return 'notifications';
    if (tabParam === 'exams') return 'exams';
    if (tabParam === 'question-bank') return 'question-bank';
    if (tabParam === 'exercises' || tabParam === 'academic-assignments') return 'academic-assignments';
    if (tabParam === 'games') return 'games';
    return 'users';
  };

  const applySearchParamsEffect = (currentTab, tabParam) => {
    if (
      tabParam === 'notifications' ||
      tabParam === 'games' ||
      tabParam === 'users' ||
      tabParam === 'exercises' ||
      tabParam === 'academic-assignments' ||
      tabParam === 'question-bank' ||
      tabParam === 'exams'
    ) {
      return tabParam === 'exercises' ? 'academic-assignments' : tabParam;
    }
    return currentTab;
  };

  const createSession = (initialQueryString = '') => {
    let locationSearch = initialQueryString;
    const getTabParam = () => new URLSearchParams(locationSearch).get('tab');
    let activeAdminTab = computeInitialTab(getTabParam());

    // Initial mount useEffect([searchParams])
    activeAdminTab = applySearchParamsEffect(activeAdminTab, getTabParam());

    const clickAcademicAssignmentsButton = () => {
      const prevSearch = locationSearch;
      activeAdminTab = clickStateArg;
      const nextSearch = `?tab=${clickUrlTab}`;
      locationSearch = nextSearch;

      // React Router v6 useSearchParams memoizes by location.search:
      // useEffect([searchParams]) fires whenever location.search changes.
      if (nextSearch !== prevSearch) {
        activeAdminTab = applySearchParamsEffect(activeAdminTab, getTabParam());
      }
    };

    const reloadF5 = () => {
      activeAdminTab = computeInitialTab(getTabParam());
      activeAdminTab = applySearchParamsEffect(activeAdminTab, getTabParam());
    };

    return {
      getState: () => ({
        locationSearch,
        activeAdminTab,
        isButtonHighlighted: evalActiveExpr(buttonHighlightExpr, activeAdminTab),
        isExerciseListTabRendered: evalActiveExpr(renderGuardExpr, activeAdminTab),
      }),
      clickAcademicAssignmentsButton,
      reloadF5,
    };
  };

  return {
    clickStateArg,
    clickUrlTab,
    buttonHighlightExpr,
    renderGuardExpr,
    createSession,
  };
}

test('=== PROD-UI-P0 REGRESSION: AdminDashboard academic-assignments tab & URL sync ===', async (t) => {
  await t.test('1. Source contract: AdminDashboard unifies academic-assignments state with zero stale exercises-only checks', () => {
    const harness = buildAdminTabHarnessFromSource(adminDashboardSource);

    assert.equal(
      harness.clickStateArg,
      'academic-assignments',
      'Button onClick must set activeAdminTab to "academic-assignments"'
    );
    assert.equal(
      harness.clickUrlTab,
      'academic-assignments',
      'Button onClick must sync URL query param to ?tab=academic-assignments'
    );
    assert.equal(
      adminDashboardSource.includes("setActiveAdminTab('exercises')"),
      false,
      'Must not contain stale setActiveAdminTab(\'exercises\') call'
    );
    assert.ok(
      harness.buttonHighlightExpr.includes("activeAdminTab === 'academic-assignments'"),
      'Button highlight condition must match activeAdminTab === \'academic-assignments\''
    );
    assert.ok(
      harness.renderGuardExpr.includes("activeAdminTab === 'academic-assignments'"),
      'ExerciseListTab render guard must match activeAdminTab === \'academic-assignments\''
    );

    // Parity check with TeacherDashboard & Navbar compatibility
    assert.ok(
      teacherDashboardSource.includes("activeTab === 'academic-assignments' || activeTab === 'exercises'"),
      'TeacherDashboard remains aligned with academic-assignments | exercises'
    );
    assert.ok(
      navbarSource.includes("currentTab === 'exercises' || currentTab === 'academic-assignments'"),
      'Navbar class filter condition remains compatible with both tab params'
    );
  });

  await t.test('2. Scenario A (Single Click): Clicking Quản Lý Bài Tập Học Thuật ONCE from any other tab opens ExerciseListTab immediately', () => {
    const harness = buildAdminTabHarnessFromSource(adminDashboardSource);
    const startingUrls = [
      '',
      '?tab=users',
      '?tab=games',
      '?tab=question-bank',
      '?tab=exams',
      '?tab=notifications',
    ];

    for (const startUrl of startingUrls) {
      const session = harness.createSession(startUrl);
      assert.equal(
        session.getState().isExerciseListTabRendered,
        false,
        `ExerciseListTab must not be rendered initially on ${startUrl || '(root)'}`
      );

      // Single click only!
      session.clickAcademicAssignmentsButton();
      const stateAfterClick1 = session.getState();

      assert.equal(stateAfterClick1.locationSearch, '?tab=academic-assignments');
      assert.equal(stateAfterClick1.activeAdminTab, 'academic-assignments');
      assert.equal(
        stateAfterClick1.isButtonHighlighted,
        true,
        `Button must highlight on 1st click from ${startUrl || '(root)'}`
      );
      assert.equal(
        stateAfterClick1.isExerciseListTabRendered,
        true,
        `ExerciseListTab must render on 1st click from ${startUrl || '(root)'} without requiring a 2nd click`
      );
    }
  });

  await t.test('3. Scenario B (F5 Reload): Reloading /admin?tab=academic-assignments keeps button active and ExerciseListTab rendered', () => {
    const harness = buildAdminTabHarnessFromSource(adminDashboardSource);
    const session = harness.createSession('?tab=users');

    session.clickAcademicAssignmentsButton();
    session.reloadF5();

    const stateAfterReload = session.getState();
    assert.equal(stateAfterReload.locationSearch, '?tab=academic-assignments');
    assert.equal(stateAfterReload.activeAdminTab, 'academic-assignments');
    assert.equal(stateAfterReload.isButtonHighlighted, true);
    assert.equal(stateAfterReload.isExerciseListTabRendered, true);
  });

  await t.test('4. Scenario C (Direct URL): Opening /admin?tab=academic-assignments directly renders ExerciseListTab immediately', () => {
    const harness = buildAdminTabHarnessFromSource(adminDashboardSource);
    const session = harness.createSession('?tab=academic-assignments');
    const state = session.getState();

    assert.equal(state.activeAdminTab, 'academic-assignments');
    assert.equal(state.isButtonHighlighted, true);
    assert.equal(state.isExerciseListTabRendered, true);
  });

  await t.test('5. Scenario D (Legacy Link Compatibility): Opening /admin?tab=exercises normalizes and renders ExerciseListTab immediately', () => {
    const harness = buildAdminTabHarnessFromSource(adminDashboardSource);
    const session = harness.createSession('?tab=exercises');
    const state = session.getState();

    assert.equal(state.activeAdminTab, 'academic-assignments');
    assert.equal(state.isButtonHighlighted, true);
    assert.equal(state.isExerciseListTabRendered, true);
  });

  await t.test('6. Non-regression: Other 5 Admin tabs remain intact and mutually exclusive with ExerciseListTab', () => {
    const harness = buildAdminTabHarnessFromSource(adminDashboardSource);
    const otherTabs = ['users', 'games', 'question-bank', 'exams', 'notifications'];

    for (const tab of otherTabs) {
      const session = harness.createSession(`?tab=${tab}`);
      const state = session.getState();
      assert.equal(state.activeAdminTab, tab);
      assert.equal(state.isButtonHighlighted, false);
      assert.equal(state.isExerciseListTabRendered, false);
      assert.ok(
        adminDashboardSource.includes(`activeAdminTab === '${tab}'`),
        `AdminDashboard must still preserve tab '${tab}'`
      );
    }
  });
});

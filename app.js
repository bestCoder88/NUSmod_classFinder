const API_BASE = "https://api.nusmods.com/v2";
const MAX_RESULTS = 80;

const filters = document.querySelector("#filters");
const academicYear = document.querySelector("#academic-year");
const moduleQuery = document.querySelector("#module-query");
const lateOnly = document.querySelector("#late-only");
const startTime = document.querySelector("#start-time");
const addTakenModule = document.querySelector("#add-taken-module");
const takenModuleList = document.querySelector("#taken-module-list");
const loadStatus = document.querySelector("#load-status");
const resultSummary = document.querySelector("#result-summary");
const results = document.querySelector("#results");
const resetFilters = document.querySelector("#reset-filters");
const resultTemplate = document.querySelector("#result-template");

const datasetCache = new Map();
const timetableCache = new Map();
const detailCache = new Map();
let modules = [];
let activeTimetableLoad = 0;
let activePrerequisiteLoad = 0;
let timetableProgress = null;
let submittedFilters = readFilterValues();

function selectedSemester() {
  return Number(filters.elements.semester.value);
}

function timeToNumber(value) {
  return Number(value.replace(":", ""));
}

function normalizeModuleCode(value) {
  return value.trim().toUpperCase().replace(/:[A-Z0-9+.-]+$/, "");
}

function readTakenModules() {
  return new Set(
    [...takenModuleList.querySelectorAll('input[name="takenModule"]')]
      .map((input) => normalizeModuleCode(input.value))
      .filter(Boolean),
  );
}

function readFilterValues() {
  return {
    lateOnly: lateOnly.checked,
    moduleQuery: moduleQuery.value.trim().toLowerCase(),
    startTime: timeToNumber(startTime.value),
    takenModules: readTakenModules(),
  };
}

function getSemesterData(module) {
  return module.semesterData?.find((semester) => semester.semester === selectedSemester());
}

function timetableKey(year, semester, moduleCode) {
  return `${year}:${semester}:${moduleCode}`;
}

function cachedTimetable(module) {
  return timetableCache.get(timetableKey(academicYear.value, selectedSemester(), module.moduleCode));
}

function detailKey(year, moduleCode) {
  return `${year}:${moduleCode}`;
}

function moduleMatchesSearch(module, query) {
  if (!query) {
    return true;
  }

  return module.moduleCode.toLowerCase().startsWith(query);
}

function isELearningSlot(slot) {
  return /^e[-_\s]?learn(?:ing)?/i.test(slot.venue ?? "");
}

function matchedSlots(module) {
  const timetable = cachedTimetable(module) ?? [];

  if (!submittedFilters.lateOnly) {
    return timetable.slice(0, 4);
  }

  return timetable
    .filter(
      (slot) =>
        Number(slot.startTime) >= submittedFilters.startTime || isELearningSlot(slot),
    )
    .sort((left, right) => Number(left.startTime) - Number(right.startTime))
    .slice(0, 4);
}

function treeMatchesTakenModules(tree, takenModules) {
  if (!tree) {
    return null;
  }

  if (typeof tree === "string") {
    return takenModules.has(normalizeModuleCode(tree));
  }

  if (Array.isArray(tree)) {
    return tree.every((node) => treeMatchesTakenModules(node, takenModules) === true);
  }

  if (tree.and) {
    return tree.and.every((node) => treeMatchesTakenModules(node, takenModules) === true);
  }

  if (tree.or) {
    return tree.or.some((node) => treeMatchesTakenModules(node, takenModules) === true);
  }

  return null;
}

function prerequisiteState(module) {
  if (!module.prerequisite) {
    return { label: "No prerequisite listed", className: "met", passes: true };
  }

  if (treeMatchesTakenModules(module.prereqTree, submittedFilters.takenModules) === true) {
    return { label: "Prerequisite met", className: "met", passes: true };
  }

  return {
    label: "Prerequisite not met",
    className: "review",
    passes: false,
  };
}

function slotLabel(slot) {
  const start = `${slot.startTime.slice(0, 2)}:${slot.startTime.slice(2)}`;
  const end = `${slot.endTime.slice(0, 2)}:${slot.endTime.slice(2)}`;
  return `${slot.day} ${start}-${end} | ${slot.lessonType} ${slot.classNo} | ${slot.venue}`;
}

function renderEmpty(message) {
  results.replaceChildren();
  const empty = document.createElement("li");
  empty.className = "empty-state";
  empty.textContent = message;
  results.append(empty);
}

function renderResult(module, slots, state) {
  const item = resultTemplate.content.cloneNode(true);
  item.querySelector(".module-code").textContent = module.moduleCode;
  item.querySelector(".module-title").textContent = module.title;
  item.querySelector(".faculty").textContent = module.faculty ?? "Faculty not listed";
  item.querySelector(".credits").textContent = `${module.moduleCredit ?? "?"} MC`;

  const prereqState = item.querySelector(".prereq-state");
  prereqState.textContent = state.label;
  prereqState.classList.add(state.className);

  const moduleLink = item.querySelector(".module-link");
  moduleLink.href = `https://nusmods.com/courses/${module.moduleCode}`;
  moduleLink.setAttribute("aria-label", `Open ${module.moduleCode} on NUSMods`);

  const slotList = item.querySelector(".slots");
  slots.forEach((slot) => {
    const listItem = document.createElement("li");
    listItem.textContent = slotLabel(slot);
    slotList.append(listItem);
  });

  item.querySelector(".prerequisite").textContent =
    module.prerequisite ?? "NUSMods does not list a prerequisite for this module.";

  results.append(item);
}

function applyFilters() {
  if (!modules.length) {
    return;
  }

  const search = submittedFilters.moduleQuery;

  const timedModules = modules.filter((module) => {
    const slots = matchedSlots(module);
    const hasSemesterSlots = Boolean(cachedTimetable(module)?.length);
    const timingMatches = submittedFilters.lateOnly ? slots.length > 0 : hasSemesterSlots;

    return timingMatches && moduleMatchesSearch(module, search);
  });

  const missingPrerequisiteTrees = timedModules.filter(
    (module) =>
      submittedFilters.takenModules.size &&
      module.prerequisite &&
      !detailCache.has(detailKey(academicYear.value, module.moduleCode)),
  );

  if (missingPrerequisiteTrees.length) {
    hydratePrerequisiteTrees(academicYear.value, missingPrerequisiteTrees);
    return;
  }

  const matches = timedModules
    .map((module) => {
      const slots = matchedSlots(module);
      const state = prerequisiteState(module);
      return { module, slots, state };
    })
    .filter(({ state }) => state.passes)
    .sort((left, right) => left.module.moduleCode.localeCompare(right.module.moduleCode));

  results.replaceChildren();
  matches.slice(0, MAX_RESULTS).forEach(({ module, slots, state }) => {
    renderResult(module, slots, state);
  });

  if (!matches.length) {
    renderEmpty("No modules match these filters.");
  }

  const shown = Math.min(matches.length, MAX_RESULTS);
  if (timetableProgress?.semester === selectedSemester()) {
    resultSummary.textContent = `${shown} of ${matches.length} currently loaded matches shown for semester ${selectedSemester()}. Timetables ${timetableProgress.completed.toLocaleString()} of ${timetableProgress.total.toLocaleString()} loaded.`;
    return;
  }

  resultSummary.textContent = `${shown} of ${matches.length} matching modules shown for semester ${selectedSemester()}.`;
}

function loadedStatus(timetableCount) {
  return `${modules.length.toLocaleString()} modules and ${timetableCount.toLocaleString()} timetables loaded`;
}

async function hydratePrerequisiteTrees(year, candidates) {
  const loadId = ++activePrerequisiteLoad;
  let completed = 0;

  const updateProgress = () => {
    if (loadId === activePrerequisiteLoad) {
      resultSummary.textContent = `Loading ${completed.toLocaleString()} of ${candidates.length.toLocaleString()} prerequisite trees.`;
    }
  };

  renderEmpty("Checking prerequisites for the matching modules.");
  updateProgress();

  async function loadDetail(module) {
    const key = detailKey(year, module.moduleCode);

    try {
      const response = await fetch(`${API_BASE}/${year}/modules/${module.moduleCode}.json`);
      const detail = response.ok ? await response.json() : null;
      detailCache.set(key, detail);
      module.prereqTree = detail?.prereqTree;
    } catch {
      detailCache.set(key, null);
    }

    completed += 1;
    if (completed === candidates.length || completed % 10 === 0) {
      updateProgress();
    }
  }

  let nextModuleIndex = 0;
  const workerCount = Math.min(12, candidates.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (nextModuleIndex < candidates.length) {
      const module = candidates[nextModuleIndex];
      nextModuleIndex += 1;
      await loadDetail(module);
    }
  });

  await Promise.all(workers);

  if (loadId === activePrerequisiteLoad) {
    applyFilters();
  }
}

function createTakenModuleRow(value = "") {
  const row = document.createElement("label");
  row.className = "taken-module-row";

  const label = document.createElement("span");
  label.className = "sr-only";
  label.textContent = "Completed module code";

  const input = document.createElement("input");
  input.name = "takenModule";
  input.type = "text";
  input.placeholder = "CS1010";
  input.autocomplete = "off";
  input.value = value;

  const remove = document.createElement("button");
  remove.className = "remove-module";
  remove.type = "button";
  remove.textContent = "Remove";
  remove.setAttribute("aria-label", "Remove completed module");

  row.append(label, input, remove);
  return row;
}

function resetTakenModules() {
  takenModuleList.replaceChildren(createTakenModuleRow());
}

async function hydrateSemesterTimetables(year, semester) {
  const loadId = ++activeTimetableLoad;
  const semesterModules = modules.filter((module) =>
    module.semesterData?.some((semesterData) => semesterData.semester === semester),
  );
  const pending = semesterModules.filter(
    (module) => !timetableCache.has(timetableKey(year, semester, module.moduleCode)),
  );

  if (!pending.length) {
    loadStatus.textContent = `${modules.length.toLocaleString()} modules loaded`;
    applyFilters();
    return;
  }

  let completed = 0;
  timetableProgress = { completed, semester, total: pending.length };
  const updateProgress = () => {
    if (loadId !== activeTimetableLoad) {
      return;
    }

    timetableProgress = { completed, semester, total: pending.length };
    loadStatus.textContent = `Loading ${completed.toLocaleString()} of ${pending.length.toLocaleString()} timetables...`;

    if (completed) {
      applyFilters();
    }
  };

  resultSummary.textContent = `Preparing semester ${semester} timetable filters.`;
  renderEmpty("Loading class slots for this semester.");
  updateProgress();

  async function loadTimetable(module) {
    const key = timetableKey(year, semester, module.moduleCode);

    try {
      const response = await fetch(
        `${API_BASE}/${year}/semesters/${semester}/${module.moduleCode}/timetable.json`,
      );
      timetableCache.set(key, response.ok ? await response.json() : []);
    } catch {
      timetableCache.set(key, []);
    }

    completed += 1;
    if (completed === pending.length || completed % 25 === 0) {
      updateProgress();
    }
  }

  let nextModuleIndex = 0;
  const workerCount = Math.min(24, pending.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (nextModuleIndex < pending.length) {
      const module = pending[nextModuleIndex];
      nextModuleIndex += 1;
      await loadTimetable(module);
    }
  });

  await Promise.all(workers);

  if (loadId !== activeTimetableLoad) {
    return;
  }

  timetableProgress = null;
  loadStatus.textContent = loadedStatus(semesterModules.length);
  applyFilters();
}

async function loadDataset(year) {
  loadStatus.textContent = `Loading ${year} module data...`;
  results.replaceChildren();
  renderEmpty("Fetching NUSMods module data. The first load can take a moment.");

  try {
    if (!datasetCache.has(year)) {
      const response = await fetch(`${API_BASE}/${year}/moduleInfo.json`);

      if (!response.ok) {
        throw new Error(`NUSMods returned HTTP ${response.status}.`);
      }

      datasetCache.set(year, await response.json());
    }

    modules = datasetCache.get(year);
    await hydrateSemesterTimetables(year, selectedSemester());
  } catch (error) {
    modules = [];
    loadStatus.textContent = "Dataset unavailable";
    resultSummary.textContent = "The NUSMods request failed.";
    renderEmpty(`${error.message} Check the academic year and try again.`);
  }
}

filters.addEventListener("change", (event) => {
  if (event.target === academicYear) {
    loadDataset(academicYear.value);
    return;
  }

  if (event.target.name === "semester") {
    hydrateSemesterTimetables(academicYear.value, selectedSemester());
  }
});

filters.addEventListener("submit", (event) => {
  event.preventDefault();
  submittedFilters = readFilterValues();
  applyFilters();
});

addTakenModule.addEventListener("click", () => {
  const row = createTakenModuleRow();
  takenModuleList.append(row);
  row.querySelector("input").focus();
});

takenModuleList.addEventListener("click", (event) => {
  if (!event.target.classList.contains("remove-module")) {
    return;
  }

  event.target.closest(".taken-module-row").remove();

  if (!takenModuleList.querySelector(".taken-module-row")) {
    resetTakenModules();
  }
});

resetFilters.addEventListener("click", () => {
  filters.reset();
  resetTakenModules();
  submittedFilters = readFilterValues();
  loadDataset(academicYear.value);
});

loadDataset(academicYear.value);

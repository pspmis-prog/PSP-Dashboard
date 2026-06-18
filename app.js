// App State Variables
let jobs = [];
let operators = [];
let materials = [];
let auditLogs = [];
let selectedJobKp = null;
let timerIntervalId = null;
let activeMaskingSubtab = "masking-subtab-queue"; // Default sub-tab
let selectedOperatorName = null; // Operator modal selection state
let selectedShiftName = "A Shift"; // Shift modal selection state
let selectedHoldReason = null; // Hold Reason touch select state

// Logged In User State
let currentUser = null;
let pendingSyncCount = 0;
const materialSyncTimers = {};

const scriptUrl = "https://script.google.com/macros/s/AKfycby82F6iIPoNSluJPyZHJZtBZ2palCoQ6kUft0Xj9ekOIPgSFaasBtbNZcGKBI-H2SVZCQ/exec";
window.scriptUrl = scriptUrl;

// Local database management for Mock Users
const MOCK_DB = {
  getUsers() {
    return JSON.parse(localStorage.getItem('mock_db_users') || '[]');
  },
  saveUsers(users) {
    localStorage.setItem('mock_db_users', JSON.stringify(users));
  },
  addUser(user, password) {
    const users = this.getUsers();
    users.push(user);
    this.saveUsers(users);
    
    const passwords = JSON.parse(localStorage.getItem('mock_db_passwords') || '{}');
    passwords[user.email] = password;
    localStorage.setItem('mock_db_passwords', JSON.stringify(passwords));
  }
};

async function syncMaskingQueueFromBackend() {
  try {
    const response = await fetch(scriptUrl + "?process=MASKING");
    if (!response.ok) throw new Error("HTTP error " + response.status);
    const backendJobs = await response.json();
    console.log("Fetched masking queue from backend:", backendJobs);
    
    let updated = false;
    backendJobs.forEach(bj => {
      let localJob = jobs.find(j => j.kpNumber === bj.kpNo);
      if (localJob) {
        if (!localJob.rowIndex) {
          localJob.rowIndex = bj.rowIndex;
          updated = true;
        }
      } else {
        // Add new job from backend
        const newJob = {
          kpNumber: bj.kpNo,
          partName: bj.materialName || "Unknown Part",
          customer: bj.customerName || "Unknown Customer",
          quantity: Number(bj.qty) || 1,
          processType: bj.jcNo || "Plasma",
          priority: "Normal",
          inspectionDate: new Date().toISOString().split('T')[0],
          receivedDate: new Date().toISOString().split('T')[0],
          currentDepartment: "Masking",
          status: "Pending",
          rowIndex: bj.rowIndex,
          masking: {
            operatorName: "",
            shift: "",
            status: "Pending",
            startTime: null,
            endTime: null,
            durationMs: 0,
            activeTimeMs: 0,
            lastStartedAt: null,
            lastPausedAt: null,
            holdHistory: [],
            materials: []
          },
          spraying: { status: "Pending" },
          grinding: { status: "Pending" },
          polishing: { status: "Pending" },
          finalInspection: { status: "Pending" },
          dispatch: { status: "Pending" }
        };
        jobs.push(newJob);
        updated = true;
      }
    });

    if (updated) {
      saveState();
      renderAll();
    }
  } catch (err) {
    console.warn("Could not sync masking queue from backend (offline?):", err);
  }
}

async function syncMaskingJobToBackend(job, nextDept) {
  if (!job.rowIndex) {
    console.warn("No rowIndex found for job", job.kpNumber, "- cannot update Google Sheets.");
    return;
  }
  
  try {
    const payload = {
      type: "SAVE_MASKING_JOB",
      rowIndex: job.rowIndex,
      kpNo: job.kpNumber,
      qty: job.quantity,
      doerQty: job.quantity,
      startTime: job.masking.startTime,
      endTime: job.masking.endTime,
      nextProcess: nextDept || "Spraying",
      operatorName: job.masking.operatorName || "System"
    };

    console.log("Sending SAVE_MASKING_JOB to backend:", payload);
    const response = await fetch(scriptUrl, {
      method: "POST",
      headers: {
        "Content-Type": "text/plain"
      },
      body: JSON.stringify(payload)
    });
    
    if (!response.ok) throw new Error("HTTP error " + response.status);
    const result = await response.json();
    console.log("Saved masking job response from backend:", result);
    
    // Refresh spraying iframe if active
    const sprayingIframe = document.getElementById("spraying-iframe");
    if (sprayingIframe && sprayingIframe.contentWindow) {
      sprayingIframe.contentWindow.dispatchEvent(new CustomEvent("refresh-spraying-data"));
    }
  } catch (err) {
    console.error("Failed to sync completed masking job to backend:", err);
  }
}

// DOM Elements
const clockElement = document.getElementById("header-clock");
const shiftSelect = document.getElementById("header-shift-select");

// Sidebar Badges
const badgeInspection = document.getElementById("badge-count-inspection");
const badgeMasking = document.getElementById("badge-count-masking");
const badgeSpraying = document.getElementById("badge-count-spraying");

// TAB panes & navigation
const navButtons = document.querySelectorAll(".nav-btn");
const tabPanes = document.querySelectorAll(".tab-pane");

// Initialize application
window.addEventListener("DOMContentLoaded", () => {
  initApp();
});

// Role to Menu Mappings
const ROLE_PERMISSIONS = {
  super_admin: [
    'tab-overview', 'tab-inspection', 'tab-masking', 'tab-spraying', 
    'tab-grinding', 'tab-polishing', 'tab-final-inspection', 'tab-dispatch', 
    'tab-audit-logs', 'tab-user-management'
  ],
  production_admin: [
    'tab-overview', 'tab-inspection', 'tab-masking', 'tab-spraying', 
    'tab-grinding', 'tab-polishing', 'tab-final-inspection', 'tab-dispatch'
  ],
  hr_admin: [
    'tab-overview', 'tab-inspection', 'tab-masking', 'tab-spraying', 
    'tab-grinding', 'tab-polishing', 'tab-final-inspection', 'tab-dispatch'
  ],
  quality_admin: [
    'tab-overview', 'tab-inspection', 'tab-final-inspection'
  ],
  operator: {
    Masking: ['tab-masking'],
    Spraying: ['tab-spraying'],
    Grinding: ['tab-grinding'],
    Polishing: ['tab-polishing']
  }
};

function getCleanDeptKey(dept) {
  if (!dept) return "";
  const d = dept.toLowerCase().trim();
  if (d.includes("mask")) return "Masking";
  if (d.includes("spray")) return "Spraying";
  if (d.includes("grind")) return "Grinding";
  if (d.includes("polish")) return "Polishing";
  return dept;
}

function isTabAuthorized(tabId) {
  if (!currentUser) return false;
  const role = currentUser.role;
  if (role === 'super_admin') return ROLE_PERMISSIONS.super_admin.includes(tabId);
  if (role === 'production_admin') return ROLE_PERMISSIONS.production_admin.includes(tabId);
  if (role === 'hr_admin') return ROLE_PERMISSIONS.hr_admin.includes(tabId);
  if (role === 'quality_admin') return ROLE_PERMISSIONS.quality_admin.includes(tabId);
  if (role === 'operator') {
    const dept = getCleanDeptKey(currentUser.department);
    const allowed = ROLE_PERMISSIONS.operator[dept] || [];
    return allowed.includes(tabId);
  }
  return false;
}

function getDefaultTab() {
  if (!currentUser) return 'tab-masking';
  const role = currentUser.role;
  if (role === 'operator') {
    const dept = getCleanDeptKey(currentUser.department);
    if (dept === 'Masking') return 'tab-masking';
    if (dept === 'Spraying') return 'tab-spraying';
    if (dept === 'Grinding') return 'tab-grinding';
    if (dept === 'Polishing') return 'tab-polishing';
  }
  if (role === 'quality_admin') return 'tab-inspection';
  return 'tab-overview';
}

async function initApp() {
  // 1. Session check
  const userStr = localStorage.getItem("psp_logged_in_user");
  if (!userStr) {
    window.location.href = "login.html";
    return;
  }
  try {
    currentUser = JSON.parse(userStr);
    if (!currentUser || !currentUser.active) {
      localStorage.removeItem("psp_logged_in_user");
      window.location.href = "login.html";
      return;
    }
  } catch (e) {
    localStorage.removeItem("psp_logged_in_user");
    window.location.href = "login.html";
    return;
  }

  // Set up permissions and initial routing IMMEDIATELY to prevent UI flicker
  initTheme();
  startClock();
  setupNav();
  setupMaskingSubtabs();
  setupHamburger();
  populateHeaderUser();
  applySidebarPermissions();
  
  // Set up Hash Router triggers
  window.addEventListener("hashchange", handleRouting);
  // Run initial routing on startup (silently redirecting to authorized default)
  handleRouting(true);
  
  // Now load live state from Google Sheets in the background
  await loadState();
  
  // Render again once live state is successfully loaded
  renderAll();
  
  startStateTimer();
  setupEventListeners();
  startAutoRefresh();
}


function initTheme() {
  const currentTheme = localStorage.getItem("mes_theme") || "dark";
  const icon = document.getElementById("theme-toggle-icon");
  const text = document.getElementById("theme-toggle-text");
  
  if (currentTheme === "light") {
    document.body.classList.add("light-theme");
    if (icon) icon.textContent = "🌙";
    if (text) text.textContent = "DARK";
  } else {
    document.body.classList.remove("light-theme");
    if (icon) icon.textContent = "☀️";
    if (text) text.textContent = "LIGHT";
  }
}

function toggleTheme() {
  const isLight = document.body.classList.toggle("light-theme");
  localStorage.setItem("mes_theme", isLight ? "light" : "dark");
  initTheme();
  createAuditLog("System", null, `Theme mode switched to ${isLight ? 'Light Mode' : 'Dark Mode'}`);
}

// 1. STATE & STORAGE MANAGEMENT
async function sendBackendPost(payload) {
  try {
    const response = await fetch(scriptUrl, {
      method: "POST",
      headers: {
        "Content-Type": "text/plain"
      },
      body: JSON.stringify(payload)
    });
    if (!response.ok) throw new Error("HTTP error " + response.status);
    const res = await response.json();
    if (!res.success) {
      console.error("API error details:", res.error);
      alert("API Error: " + res.error);
    }
    return res;
  } catch (err) {
    console.error("Failed to post transaction to backend:", err);
    alert("Network Error: Could not connect to Google Sheets backend.");
    throw err;
  }
}

async function loadState() {
  try {
    const [jobsRes, operatorsRes, materialsRes, auditLogsRes] = await Promise.all([
      fetch(scriptUrl + "?action=getJobs").then(r => r.json()),
      fetch(scriptUrl + "?action=getOperators").then(r => r.json()),
      fetch(scriptUrl + "?action=getMaterials").then(r => r.json()),
      fetch(scriptUrl + "?action=getAuditLogs").then(r => r.json())
    ]);

    console.log("RAW JOBS RES:", JSON.stringify(jobsRes));

    if (Array.isArray(operatorsRes) && operatorsRes.length > 0) {
      operators = operatorsRes;
    } else {
      operators = [...SEED_OPERATORS];
    }
    if (Array.isArray(materialsRes) && materialsRes.length > 0) {
      materials = materialsRes;
    } else {
      materials = [...SEED_MATERIALS];
    }

    if (Array.isArray(jobsRes)) {
      jobs = jobsRes.map(j => {
        // Safe mapping to handle legacy database format or missing fields
        const mapped = {
          kpNumber: j.kpNumber || j.kpNo || j.ID || j.jobId || "",
          partName: j.partName || j.PartName || j["Part Name"] || j.Part || j.part || "Unknown Part",
          customer: j.customer || j.Customer || j.customerName || j.CustomerName || j["Customer Name"] || "Unknown Customer",
          quantity: Number(j.quantity || j.qty || j.Qty || 1),
          processType: j.processType || j.process || j["Process Type"] || "Plasma",
          priority: j.priority || "Normal",
          inspectionDate: j.inspectionDate || new Date().toISOString().split('T')[0],
          receivedDate: j.receivedDate || "",
          currentDepartment: j.currentDepartment || j.department || j.CurrentDepartment || "Inspection",
          status: j.status || j.Status || "Pending",
          operatorName: j.operatorName || j.operator || "",
          shift: j.shift || "",
          masking: j.masking || { status: "Pending", materials: [], holdHistory: [] },
          spraying: j.spraying || { status: "Pending" },
          grinding: j.grinding || { status: "Pending" },
          polishing: j.polishing || { status: "Pending" },
          finalInspection: j.finalInspection || { status: "Pending" },
          dispatch: j.dispatch || { status: "Pending" }
        };
        
        // Ensure stage objects exist to prevent undefined properties
        mapped.masking = mapped.masking || { status: "Pending", materials: [], holdHistory: [] };
        if (mapped.currentDepartment === "Masking") {
          if (!mapped.masking.materials || mapped.masking.materials.length === 0) {
            mapped.masking.materials = [
              { name: "Masking Tape", type: "Tape", batch: "MT-2026-06", unit: "KG", plannedQty: mapped.quantity, actualQty: 0 },
              { name: "High Temperature Putty", type: "Sealant", batch: "HTP-9921", unit: "Gram", plannedQty: 350, actualQty: 0 }
            ];
          } else {
            // Self-heal any database rows missing planned quantities or types
            mapped.masking.materials.forEach(mat => {
              const matchedMat = materials.find(m => m.name.toLowerCase() === mat.name.toLowerCase());
              if (matchedMat) {
                if (!mat.type) mat.type = matchedMat.type;
                if (!mat.unit) mat.unit = matchedMat.unit;
                if (!mat.plannedQty || mat.plannedQty === 0) mat.plannedQty = matchedMat.plannedQty;
              }
            });
          }
        }
        mapped.spraying = mapped.spraying || { status: "Pending" };
        mapped.grinding = mapped.grinding || { status: "Pending" };
        mapped.polishing = mapped.polishing || { status: "Pending" };
        mapped.finalInspection = mapped.finalInspection || { status: "Pending" };
        mapped.dispatch = mapped.dispatch || { status: "Pending" };
        
        return mapped;
      });
    }
    if (Array.isArray(auditLogsRes)) {
      auditLogs = auditLogsRes
        .map(l => ({
          timestamp: l.timestamp || l.Time || l.Date || new Date().toISOString(),
          user: l.user || l.operator || l.Username || l.User || "System",
          role: l.role || "Operator",
          department: l.department || l.stage || l.Department || "Masking",
          kpNumber: l.kpNumber || l.kpNo || l.kpnumber || l.jobId || "N/A",
          action: l.action || l.Action || l.details || l.Details || "Event"
        }))
        // Filter out clearly invalid logs that result from legacy sheet queries returning lists of jobs
        .filter(l => l.action !== "Event" || l.user !== "System");
    } else {
      auditLogs = [];
    }
    console.log("State loaded successfully from Sheets backend.");
  } catch (err) {
    console.warn("Could not load state from backend (offline?):", err);
    // Offline / fallback to seed data
    if (!jobs || jobs.length === 0) {
      jobs = SEED_JOBS.map(j => {
        const copy = JSON.parse(JSON.stringify(j)); // Deep copy to prevent sharing mutation
        return copy;
      });
      operators = [...SEED_OPERATORS];
      materials = [...SEED_MATERIALS];
      auditLogs = [...SEED_AUDIT_LOGS];
    }
  }
}

function saveState() {
  // Production data is persisted live to Google Sheets via POST endpoints. No local storage write.
}


function resetData() {
  if (confirm("Are you sure you want to reset all shop floor data to defaults? This clears all active timers and custom entries.")) {
    localStorage.clear();
    location.reload();
  }
}

// 2. LIVE CLOCK (updates header timestamp)
function startClock() {
  updateClock();
  setInterval(updateClock, 1000);
}

function startAutoRefresh() {
  setInterval(async () => {
    if (pendingSyncCount > 0) {
      console.log("Skipping auto-refresh because backend sync is in progress.");
      return;
    }
    try {
      await loadState();
      renderAll();
      console.log("Auto-refreshed state from Google Sheets database.");
    } catch (e) {
      console.warn("Auto-refresh failed:", e);
    }
  }, 15000); // Poll every 15 seconds
}


function updateClock() {
  const now = new Date();
  const formatDigit = (num) => num.toString().padStart(2, '0');
  const dateStr = `${now.getFullYear()}-${formatDigit(now.getMonth() + 1)}-${formatDigit(now.getDate())}`;
  const timeStr = `${formatDigit(now.getHours())}:${formatDigit(now.getMinutes())}:${formatDigit(now.getSeconds())}`;
  clockElement.textContent = `${dateStr} ${timeStr}`;
}

// 3. NAVIGATION SWITCHER
function setupNav() {
  navButtons.forEach(btn => {
    btn.addEventListener("click", () => {
      const targetTab = btn.getAttribute("data-tab");
      if (!targetTab) return;
      const hash = targetTab.replace('tab-', '');
      window.location.hash = `#/${hash}`;
    });
  });
}

function setupMaskingSubtabs() {
  const subtabButtons = document.querySelectorAll(".masking-tab-btn");
  const subtabPanels = document.querySelectorAll(".masking-subtab-panel");

  subtabButtons.forEach(btn => {
    btn.addEventListener("click", () => {
      const targetSubtab = btn.getAttribute("data-subtab");
      if (!targetSubtab) return;

      activeMaskingSubtab = targetSubtab;
      
      subtabButtons.forEach(b => b.classList.remove("active"));
      subtabPanels.forEach(p => p.classList.remove("active"));

      btn.classList.add("active");
      const targetPanel = document.getElementById(targetSubtab);
      if (targetPanel) targetPanel.classList.add("active");

      // Re-render Masking View
      renderMaskingDashboard();
    });
  });
}

function setupHamburger() {
  const hamburgerBtn = document.getElementById("btn-hamburger");
  const appContainer = document.getElementById("app-container");
  const backdrop = document.getElementById("sidebar-backdrop");

  if (hamburgerBtn) {
    hamburgerBtn.addEventListener("click", () => {
      if (window.innerWidth <= 1280) {
        appContainer.classList.toggle("sidebar-open");
      } else {
        appContainer.classList.toggle("sidebar-collapsed");
      }
    });
  }

  if (backdrop) {
    backdrop.addEventListener("click", () => {
      appContainer.classList.remove("sidebar-open");
    });
  }
}

function switchToSubtab(subtabId) {
  activeMaskingSubtab = subtabId;
  const subtabButtons = document.querySelectorAll(".masking-tab-btn");
  const subtabPanels = document.querySelectorAll(".masking-subtab-panel");

  subtabButtons.forEach(btn => {
    if (btn.getAttribute("data-subtab") === subtabId) {
      btn.classList.add("active");
    } else {
      btn.classList.remove("active");
    }
  });

  subtabPanels.forEach(panel => {
    if (panel.id === subtabId) {
      panel.classList.add("active");
    } else {
      panel.classList.remove("active");
    }
  });
}

function populateHeaderUser() {
  const display = document.getElementById("header-user-display");
  if (display && currentUser) {
    display.textContent = `${currentUser.email} (${currentUser.role.replace('_', ' ').toUpperCase()})`;
  }
}

// Get currently logged user in header
function getLoggedUser() {
  return {
    name: currentUser ? currentUser.email : "System Operator",
    shift: shiftSelect.value || "A Shift",
    role: currentUser ? currentUser.role : "System",
    department: currentUser ? currentUser.department : "System"
  };
}

function applySidebarPermissions() {
  const navBtns = document.querySelectorAll(".nav-btn");
  navBtns.forEach(btn => {
    const tabId = btn.getAttribute("data-tab");
    if (tabId && isTabAuthorized(tabId)) {
      btn.style.display = "flex";
    } else {
      btn.style.display = "none";
    }
  });
  
  const sepStages = document.getElementById("nav-sep-stages");
  const sepAdmin = document.getElementById("nav-sep-admin");
  if (currentUser && currentUser.role === 'operator') {
    if (sepStages) sepStages.style.display = "none";
    if (sepAdmin) sepAdmin.style.display = "none";
  } else {
    if (sepStages) sepStages.style.display = "block";
    if (sepAdmin) sepAdmin.style.display = "block";
  }
  
  const btnReset = document.getElementById("btn-reset-data");
  if (btnReset) {
    if (currentUser && currentUser.role === 'super_admin') {
      btnReset.style.display = "block";
    } else {
      btnReset.style.display = "none";
    }
  }

  // Load or unload the Spraying iframe dynamically based on tab permissions to prevent background execution of checks
  const sprayingIframe = document.getElementById("spraying-iframe");
  if (sprayingIframe) {
    if (isTabAuthorized("tab-spraying")) {
      if (!sprayingIframe.src || sprayingIframe.src.indexOf("spraying.html") === -1) {
        sprayingIframe.src = "spraying.html";
      }
    } else {
      sprayingIframe.src = "about:blank";
    }
  }
}

function handleRouting(isInitialLoad = false) {
  const defaultTab = getDefaultTab();
  const hash = window.location.hash || `#/${defaultTab.replace('tab-', '')}`;
  const cleanHash = hash.replace('#/', '');
  const targetTabId = `tab-${cleanHash}`;
  
  const pane = document.getElementById(targetTabId);
  if (!pane) {
    window.location.hash = `#/${defaultTab.replace('tab-', '')}`;
    return;
  }
  
  if (!isTabAuthorized(targetTabId)) {
    if (!isInitialLoad) {
      showAccessDeniedModal(cleanHash.toUpperCase());
    }
    window.location.hash = `#/${defaultTab.replace('tab-', '')}`;
    return;
  }
  
  switchToTab(targetTabId);
}

function switchToTab(tabId) {
  const navButtons = document.querySelectorAll(".nav-btn");
  const tabPanes = document.querySelectorAll(".tab-pane");
  
  navButtons.forEach(btn => {
    if (btn.getAttribute("data-tab") === tabId) {
      btn.classList.add("active");
    } else {
      btn.classList.remove("active");
    }
  });
  
  tabPanes.forEach(pane => {
    if (pane.id === tabId) {
      pane.classList.add("active");
    } else {
      pane.classList.remove("active");
    }
  });
  
  const appContainer = document.getElementById("app-container");
  if (appContainer) {
    appContainer.classList.remove("sidebar-open");
  }
  
  renderAll();
}

function showAccessDeniedModal(stageName) {
  const modal = document.getElementById("access-denied-modal");
  const reasonEl = document.getElementById("access-denied-reason");
  const detailsEl = document.getElementById("access-denied-user-details");
  if (modal && reasonEl) {
    reasonEl.textContent = `Access Denied to: ${stageName}`;
    if (detailsEl) {
      detailsEl.innerHTML = `
        <strong style="color: var(--status-hold);">Logged In User Diagnostics:</strong><br>
        <strong>Email:</strong> ${currentUser ? currentUser.email : "No active session user"}<br>
        <strong>Role:</strong> ${currentUser ? currentUser.role : "N/A"}<br>
        <strong>Department:</strong> ${currentUser ? currentUser.department : "N/A"}
      `;
    }
    modal.classList.add("active");
  }
  createAuditLog(currentUser ? currentUser.email : "System", null, `Security Alert: Unauthorized access attempt to ${stageName}`);
}

function applyControlRestrictions() {
  if (!currentUser) return;
  const isReadOnly = (currentUser.role === 'hr_admin' || currentUser.role === 'quality_admin');
  
  const timerActions = document.querySelector(".timer-actions-bar");
  if (timerActions) {
    if (isReadOnly) {
      timerActions.style.display = "none";
    } else {
      timerActions.style.display = "flex";
    }
  }
  
  const btnAddMat = document.getElementById("btn-add-mat-to-job");
  if (btnAddMat) {
    if (isReadOnly) {
      btnAddMat.style.display = "none";
    } else {
      btnAddMat.style.display = "inline-flex";
    }
  }
  
  const holdTriggerForm = document.getElementById("hold-trigger-form");
  if (holdTriggerForm) {
    if (isReadOnly) {
      holdTriggerForm.style.display = "none";
    } else {
      holdTriggerForm.style.display = "block";
    }
  }
  
  const inspectionForm = document.getElementById("inspection-job-form");
  if (inspectionForm && currentUser.role === 'hr_admin') {
    const formPanel = inspectionForm.closest(".panel");
    if (formPanel) formPanel.style.display = "none";
  } else if (inspectionForm) {
    const formPanel = inspectionForm.closest(".panel");
    if (formPanel) formPanel.style.display = "block";
  }
}

// 4. AUDIT LOGGER
async function createAuditLog(user, kpNumber, action) {
  let userRole = "System";
  let userDept = "System";
  
  if (currentUser && currentUser.email === user) {
    userRole = currentUser.role;
    userDept = currentUser.department;
  }
  
  const department = kpNumber ? (jobs.find(j => j.kpNumber === kpNumber)?.currentDepartment || "Masking") : userDept;
  
  const log = {
    timestamp: new Date().toISOString(),
    user: user,
    role: userRole,
    department: department,
    kpNumber: kpNumber || "N/A",
    action: action
  };
  
  auditLogs.unshift(log);
  renderAuditLogs();

  const payload = {
    type: "CREATE_AUDIT_LOG",
    user: user,
    department: department,
    kpNo: kpNumber || "N/A",
    action: action,
    details: `${userRole.toUpperCase()} action on component: ${action}`
  };
  
  try {
    fetch(scriptUrl, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify(payload)
    });
  } catch (err) {
    console.error("Failed to post audit log:", err);
  }
}


// 5. TIME CONVERSION UTILITIES
function formatDuration(ms) {
  if (ms === null || ms === undefined || isNaN(ms) || ms < 0) return "00:00:00";
  const seconds = Math.floor((ms / 1000) % 60);
  const minutes = Math.floor((ms / (1000 * 60)) % 60);
  const hours = Math.floor(ms / (1000 * 60 * 60));
  return [
    hours.toString().padStart(2, '0'),
    minutes.toString().padStart(2, '0'),
    seconds.toString().padStart(2, '0')
  ].join(':');
}

// 6. GLOBAL RENDERING MANAGER
function renderAll() {
  applyControlRestrictions();
  
  // Update sidebar count indicators
  updateSidebarCounts();
  
  // Render tabs
  renderWorkflowOverview();
  renderInspectionDashboard();
  renderMaskingDashboard();
  renderSprayingDashboard();
  renderGrindingDashboard();
  renderPolishingDashboard();
  renderFinalInspectionDashboard();
  renderDispatchDashboard();
  renderUserManagement();
  renderAuditLogs();
}

function updateSidebarCounts() {
  const countInspect = jobs.filter(j => j.currentDepartment === "Inspection").length;
  const countMasking = jobs.filter(j => j.currentDepartment === "Masking" && j.masking.status !== "Completed").length;
  const countSpraying = jobs.filter(j => j.currentDepartment === "Spraying" && j.spraying.status === "Pending").length;
  const countGrinding = jobs.filter(j => j.currentDepartment === "Grinding").length;
  const countPolishing = jobs.filter(j => j.currentDepartment === "Polishing").length;
  const countFinal = jobs.filter(j => j.currentDepartment === "Final Inspection").length;
  const countDispatch = jobs.filter(j => j.currentDepartment === "Dispatch").length;

  if (badgeInspection) badgeInspection.textContent = countInspect;
  if (badgeMasking) badgeMasking.textContent = countMasking;
  if (badgeSpraying) badgeSpraying.textContent = countSpraying;
  
  const badgeGrinding = document.getElementById("badge-count-grinding");
  const badgePolishing = document.getElementById("badge-count-polishing");
  const badgeFinal = document.getElementById("badge-count-final-inspection");
  const badgeDispatch = document.getElementById("badge-count-dispatch");
  
  if (badgeGrinding) badgeGrinding.textContent = countGrinding;
  if (badgePolishing) badgePolishing.textContent = countPolishing;
  if (badgeFinal) badgeFinal.textContent = countFinal;
  if (badgeDispatch) badgeDispatch.textContent = countDispatch;
}

// 7. TAB VIEW: MES WORKFLOW OVERVIEW
function renderWorkflowOverview() {
  const countInspect = jobs.filter(j => j.currentDepartment === "Inspection").length;
  const countMasking = jobs.filter(j => j.currentDepartment === "Masking" && j.masking.status !== "Completed").length;
  const countSpraying = jobs.filter(j => j.currentDepartment === "Spraying").length;
  const countGrinding = jobs.filter(j => j.currentDepartment === "Grinding").length;
  const countPolishing = jobs.filter(j => j.currentDepartment === "Polishing").length;
  const countFinal = jobs.filter(j => j.currentDepartment === "Final Inspection").length;
  const countDispatch = jobs.filter(j => j.currentDepartment === "Dispatch").length;

  document.getElementById("wf-count-inspection").textContent = countInspect;
  document.getElementById("wf-count-masking").textContent = countMasking;
  document.getElementById("wf-count-spraying").textContent = countSpraying;
  
  const wfGrinding = document.getElementById("wf-count-grinding");
  if (wfGrinding) wfGrinding.textContent = countGrinding;
  const wfPolishing = document.getElementById("wf-count-polishing");
  if (wfPolishing) wfPolishing.textContent = countPolishing;
  const wfFinal = document.getElementById("wf-count-final-inspection");
  if (wfFinal) wfFinal.textContent = countFinal;
  const wfDispatch = document.getElementById("wf-count-dispatch");
  if (wfDispatch) wfDispatch.textContent = countDispatch;

  const steps = [
    { id: "wf-step-inspection", count: countInspect },
    { id: "wf-step-masking", count: countMasking },
    { id: "wf-step-spraying", count: countSpraying },
    { id: "wf-step-grinding", count: countGrinding },
    { id: "wf-step-polishing", count: countPolishing },
    { id: "wf-step-final", count: countFinal },
    { id: "wf-step-dispatch", count: countDispatch }
  ];

  steps.forEach(step => {
    const el = document.getElementById(step.id);
    if (el) {
      if (step.count > 0) {
        el.classList.remove("disabled-step");
        el.classList.add("active-step");
      } else {
        el.classList.remove("active-step");
        el.classList.add("disabled-step");
      }
    }
  });

  const tbody = document.getElementById("overview-jobs-list");
  tbody.innerHTML = "";

  jobs.forEach(job => {
    const tr = document.createElement("tr");
    
    let priorityClass = "";
    if (job.priority === "Critical") priorityClass = "text-red font-bold";
    else if (job.priority === "High") priorityClass = "text-orange";

    let statusBadge = "";
    if (job.status === "Pending") statusBadge = `<span class="badge badge-pending">Pending</span>`;
    else if (job.status === "In Progress") statusBadge = `<span class="badge badge-progress">In Progress</span>`;
    else if (job.status === "Completed") statusBadge = `<span class="badge badge-completed">Completed</span>`;
    else if (job.status === "Hold") statusBadge = `<span class="badge badge-hold">Hold</span>`;
    else statusBadge = `<span class="badge badge-normal">${job.status}</span>`;

    tr.innerHTML = `
      <td class="font-mono font-bold text-cyan">${job.kpNumber}</td>
      <td>${job.partName}</td>
      <td>${job.customer}</td>
      <td class="font-mono">${job.quantity}</td>
      <td><span class="badge badge-normal">${job.processType}</span></td>
      <td><strong>${job.currentDepartment} Department</strong></td>
      <td>${statusBadge}</td>
      <td class="${priorityClass}">${job.priority}</td>
    `;
    tbody.appendChild(tr);
  });
}

// ── Global helper: transition a job to any stage ──
function transitionToStage(job, stageName, operatorName) {
  job.currentDepartment = stageName;
  job.status = "Pending";
  
  if (stageName === "Masking") {
    job.masking = job.masking || {};
    job.masking.status = "Pending";
    if (!job.masking.materials || job.masking.materials.length === 0) {
      job.masking.materials = [
        { name: "Masking Tape", type: "Tape", batch: "MT-2026-06", unit: "KG", plannedQty: job.quantity, actualQty: 0 },
        { name: "High Temperature Putty", type: "Sealant", batch: "HTP-9921", unit: "Gram", plannedQty: 350, actualQty: 0 }
      ];
    }
  } else if (stageName === "Spraying") {
    job.spraying = job.spraying || {};
    job.spraying.status = "Pending";
  } else if (stageName === "Grinding") {
    job.grinding = job.grinding || {};
    job.grinding.status = "Pending";
  } else if (stageName === "Polishing") {
    job.polishing = job.polishing || {};
    job.polishing.status = "Pending";
  } else if (stageName === "Final Inspection") {
    job.finalInspection = job.finalInspection || {};
    job.finalInspection.status = "Pending";
  } else if (stageName === "Dispatch") {
    job.dispatch = job.dispatch || {};
    job.dispatch.status = "Pending";
  }
}

// 8. TAB VIEW: INSPECTION DASHBOARD (Simulated Job Registration & Approval)
function renderInspectionDashboard() {
  const tbody = document.getElementById("inspection-queue-list");
  tbody.innerHTML = "";

  const inspectJobs = jobs.filter(j => j.currentDepartment === "Inspection");

  if (inspectJobs.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="text-center text-muted">No components under active inspection.</td></tr>`;
    return;
  }

  inspectJobs.forEach(job => {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td class="font-mono font-bold text-cyan">${job.kpNumber}</td>
      <td>${job.partName}</td>
      <td>${job.customer}</td>
      <td class="font-mono">${job.quantity}</td>
      <td><span class="badge badge-normal">${job.processType}</span></td>
      <td><span class="badge badge-pending">Inspection Pending</span></td>
      <td>
        <select id="inspect-next-stage-${job.kpNumber}" class="form-input select-sm" style="display:inline-block; width:auto; margin-right:5px; height:30px; padding:2px 5px; font-size:12px;">
          <option value="Inspection">Inspection</option>
          <option value="Masking" selected>Masking</option>
          <option value="Spraying">Spraying</option>
          <option value="Grinding">Grinding</option>
          <option value="Polishing">Polishing</option>
          <option value="Final Inspection">Final Inspection</option>
          <option value="Dispatch">Dispatch</option>
        </select>
        <button class="btn btn-success btn-xs" onclick="approveInspectionJob('${job.kpNumber}')">Approve Job</button>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

async function approveInspectionJob(kpNumber) {
  const job = jobs.find(j => j.kpNumber === kpNumber);
  if (job) {
    const selectEl = document.getElementById(`inspect-next-stage-${kpNumber}`);
    const nextDept = selectEl ? selectEl.value : "Masking";
    
    const payload = {
      type: "END_CYCLE",
      kpNo: kpNumber,
      stage: "Inspection",
      operatorName: getLoggedUser().name,
      endTime: new Date().toISOString(),
      activeTimeMs: 0,
      nextStage: nextDept
    };
    
    // Optimistic UI mutation
    transitionToStage(job, nextDept, getLoggedUser().name);
    renderAll();
    
    // Background sync
    pendingSyncCount++;
    sendBackendPost(payload)
      .then(() => {
        pendingSyncCount--;
        if (pendingSyncCount === 0) {
          return loadState().then(() => renderAll());
        }
      })
      .catch(err => {
        pendingSyncCount--;
        console.error("Failed to sync inspection approval to backend:", err);
        if (pendingSyncCount === 0) {
          return loadState().then(() => renderAll());
        }
      });
  }
}


// 9. TAB VIEW: MASKING DASHBOARD
function renderMaskingDashboard() {
  // Update supervisor cards and production summaries
  renderSupervisorPanel();
  renderDailySummary();
  
  // Render queues, cards, histories
  renderLiveJobQueue();
  renderActiveJobTimer();
  renderActiveJobCards();
  renderMaterialConsumption();
  renderHoldManagementPanel();
  renderOperatorRegistry();
  renderCycleChronology();
  renderJobHistory();
}

// Module 7: Supervisor Control Panel
function renderSupervisorPanel() {
  const waiting = jobs.filter(j => j.currentDepartment === "Masking" && j.masking?.status === "Pending").length;
  const progress = jobs.filter(j => j.currentDepartment === "Masking" && j.masking?.status === "In Progress").length;
  const completed = jobs.filter(j => j.masking?.status === "Completed").length;
  
  // Active operators count is number of operators assigned to current running jobs
  const runningJobs = jobs.filter(j => j.currentDepartment === "Masking" && j.masking?.status === "In Progress");
  const activeOpsSet = new Set(runningJobs.map(j => j.masking?.operatorName).filter(Boolean));
  const activeOpsCount = activeOpsSet.size;

  // Calculate Average Cycle Time of Completed Masking jobs
  const completedMaskingJobs = jobs.filter(j => j.masking?.status === "Completed");
  let avgCycleStr = "00:00:00";
  if (completedMaskingJobs.length > 0) {
    const totalDuration = completedMaskingJobs.reduce((sum, j) => sum + (j.masking?.durationMs || 0), 0);
    const avgMs = totalDuration / completedMaskingJobs.length;
    avgCycleStr = formatDuration(avgMs);
  }

  // Calculate Department Utilization: (Active Operators / Total Shift Capacity (e.g. 5)) * 100
  const totalOpsCapacity = operators.length || 5;
  const utilization = Math.round((activeOpsCount / totalOpsCapacity) * 100);

  document.getElementById("sup-kps-waiting").textContent = waiting;
  document.getElementById("sup-kps-progress").textContent = progress;
  document.getElementById("sup-kps-completed").textContent = completed;
  document.getElementById("sup-ops-active").textContent = activeOpsCount;
  document.getElementById("sup-avg-cycle").textContent = avgCycleStr;
  document.getElementById("sup-utilization").textContent = `${utilization}%`;
}


// Module 6: Daily Production Summary
function renderDailySummary() {
  // Filter jobs completed today
  const todayStr = new Date().toISOString().split('T')[0];
  const jobsCompletedToday = jobs.filter(j => {
    if (j.masking?.status !== "Completed" || !j.masking?.endTime) return false;
    const endDay = j.masking.endTime.split('T')[0];
    return endDay === todayStr;
  });

  const kpsProcessedToday = jobsCompletedToday.length;
  const partsProcessedToday = jobsCompletedToday.reduce((sum, j) => sum + j.quantity, 0);

  // Sum materials consumed by completed jobs today
  let totalMaterialKg = 0;
  jobsCompletedToday.forEach(j => {
    j.masking?.materials?.forEach(mat => {
      let qtyKg = parseFloat(mat.actualQty) || 0;
      if (mat.unit.toLowerCase() === "gram" || mat.unit.toLowerCase() === "g") {
        qtyKg = qtyKg / 1000; // Normalise to KG
      }
      totalMaterialKg += qtyKg;
    });
  });

  const pendingKpsLeft = jobs.filter(j => j.currentDepartment === "Masking" && j.masking?.status !== "Completed").length;


  document.getElementById("day-kps-processed").textContent = kpsProcessedToday;
  document.getElementById("day-parts-processed").textContent = partsProcessedToday;
  document.getElementById("day-material-consumed").textContent = `${totalMaterialKg.toFixed(2)} KG`;
  document.getElementById("day-jobs-pending").textContent = pendingKpsLeft;
  document.getElementById("day-jobs-completed").textContent = kpsProcessedToday;
  document.getElementById("day-shift-display").textContent = getLoggedUser().shift;
}

// Module 1: Live Job Queue
function renderLiveJobQueue() {
  const cardsContainer = document.getElementById("masking-queue-cards");
  if (!cardsContainer) return;
  cardsContainer.innerHTML = "";

  // Get active queue filters
  const filterKp = document.getElementById("filter-kp").value.toLowerCase();
  const filterCust = document.getElementById("filter-customer").value.toLowerCase();
  const filterProc = document.getElementById("filter-process").value;
  const filterStat = document.getElementById("filter-status").value;

  const queueJobs = jobs.filter(j => {
    // Only jobs currently in Masking, not yet Completed
    if (j.currentDepartment !== "Masking" || j.masking.status === "Completed") return false;
    
    // Apply filters
    if (filterKp && !j.kpNumber.toLowerCase().includes(filterKp)) return false;
    if (filterCust && !j.customer.toLowerCase().includes(filterCust)) return false;
    if (filterProc && j.processType !== filterProc) return false;
    if (filterStat && j.masking.status !== filterStat) return false;
    
    return true;
  });

  if (queueJobs.length === 0) {
    cardsContainer.innerHTML = `<div class="no-selection-message" style="grid-column: 1 / -1; width: 100%;">No jobs match the queue filters.</div>`;
    return;
  }

  queueJobs.forEach(job => {
    const card = document.createElement("div");
    card.className = "job-queue-card";
    
    let statusClass = "badge-pending";
    if (job.masking.status === "In Progress") statusClass = "badge-progress";
    else if (job.masking.status === "Hold") statusClass = "badge-hold";

    let priorityClass = "";
    if (job.priority === "Critical") priorityClass = "text-red font-bold";
    else if (job.priority === "High") priorityClass = "text-orange";

    let actionButton = "";
    if (job.masking.status === "Pending") {
      actionButton = `<button class="btn btn-success btn-tablet-primary" onclick="openAssignModal('${job.kpNumber}')">START MASKING</button>`;
    } else {
      actionButton = `<button class="btn btn-primary btn-tablet-primary" onclick="selectActiveJobAndSwitch('${job.kpNumber}')">VIEW STATION</button>`;
    }

    card.innerHTML = `
      <div class="job-card-header">
        <span class="job-card-kp">${job.kpNumber}</span>
        <span class="badge ${statusClass}">${job.masking.status}</span>
      </div>
      <div class="job-card-body">
        <div class="job-card-row">
          <span class="job-card-label">Part Name:</span>
          <span class="job-card-value">${job.partName}</span>
        </div>
        <div class="job-card-row">
          <span class="job-card-label">Customer:</span>
          <span class="job-card-value">${job.customer}</span>
        </div>
        <div class="job-card-row">
          <span class="job-card-label">Quantity:</span>
          <span class="job-card-value font-mono">${job.quantity} pcs</span>
        </div>
        <div class="job-card-row">
          <span class="job-card-label">Process Type:</span>
          <span class="job-card-value"><span class="badge badge-normal">${job.processType}</span></span>
        </div>
        <div class="job-card-row">
          <span class="job-card-label">Priority:</span>
          <span class="job-card-value ${priorityClass}">${job.priority}</span>
        </div>
      </div>
      <div class="job-card-actions">
        ${actionButton}
      </div>
    `;
    cardsContainer.appendChild(card);
  });
}

function selectActiveJobAndSwitch(kpNumber) {
  selectActiveJob(kpNumber);
  switchToSubtab("masking-subtab-active");
}

// Module 2: Active Operation Panel (Digital Timer)
function renderActiveJobTimer() {
  const container = document.getElementById("active-job-timer-interface");
  const noJobMsg = document.getElementById("no-active-job-message");

  if (!selectedJobKp) {
    container.style.display = "none";
    noJobMsg.style.display = "flex";
    return;
  }

  const job = jobs.find(j => j.kpNumber === selectedJobKp);
  if (!job || job.currentDepartment !== "Masking" || job.masking.status === "Completed") {
    selectedJobKp = null;
    container.style.display = "none";
    noJobMsg.style.display = "flex";
    return;
  }

  // Populate active UI fields
  noJobMsg.style.display = "none";
  container.style.display = "flex";

  document.getElementById("active-kp-no").textContent = job.kpNumber;
  document.getElementById("active-part-name").textContent = job.partName;
  document.getElementById("active-customer").textContent = job.customer;
  document.getElementById("active-qty").textContent = job.quantity;
  
  const processBadge = document.getElementById("active-process");
  processBadge.textContent = job.processType;
  
  document.getElementById("active-operator-display").textContent = job.masking.operatorName || "Unassigned";
  document.getElementById("active-shift-display").textContent = job.masking.shift || "Unassigned";

  // Cycle Status Badge Color Update
  const statusBadge = document.getElementById("active-cycle-status-badge");
  statusBadge.className = "badge";
  if (job.masking.status === "In Progress") {
    statusBadge.classList.add("badge-progress");
    statusBadge.textContent = "RUNNING";
  } else if (job.masking.status === "Hold") {
    statusBadge.classList.add("badge-hold");
    statusBadge.textContent = "ON HOLD";
  } else {
    statusBadge.classList.add("badge-normal");
    statusBadge.textContent = "STANDBY";
  }

  // Manage Action buttons layout based on status
  const btnStart = document.getElementById("btn-start-cycle");
  const btnPause = document.getElementById("btn-pause-cycle");
  const btnResume = document.getElementById("btn-resume-cycle");
  const btnEnd = document.getElementById("btn-end-cycle");

  if (job.masking.status === "Pending") {
    btnStart.style.display = "block";
    btnPause.style.display = "none";
    btnResume.style.display = "none";
    btnEnd.style.display = "none";
  } else if (job.masking.status === "In Progress") {
    btnStart.style.display = "none";
    btnPause.style.display = "block";
    btnResume.style.display = "none";
    btnEnd.style.display = "block";
  } else if (job.masking.status === "Hold") {
    btnStart.style.display = "none";
    btnPause.style.display = "none";
    btnResume.style.display = "block";
    btnEnd.style.display = "block";
  }

  updateTimerReadout(job);
}

// Module 3: Active Job Cards
function renderActiveJobCards() {
  const container = document.getElementById("active-job-cards-container");
  container.innerHTML = "";

  const activeJobs = jobs.filter(j => j.currentDepartment === "Masking" && j.masking.status !== "Pending" && j.masking.status !== "Completed");

  if (activeJobs.length === 0) {
    container.innerHTML = `<div class="no-selection-message">No running masking cycles on the shop floor.</div>`;
    return;
  }

  activeJobs.forEach(job => {
    const card = document.createElement("div");
    card.className = "active-card";
    if (job.kpNumber === selectedJobKp) {
      card.classList.add("selected-card");
    }

    card.addEventListener("click", () => {
      selectActiveJob(job.kpNumber);
    });

    let statusBadgeClass = "badge-progress";
    if (job.masking.status === "Hold") statusBadgeClass = "badge-hold";

    // Dynamic timing calculation for card
    let runningMs = job.masking.activeTimeMs || 0;
    if (job.masking.status === "In Progress" && job.masking.lastStartedAt) {
      const start = new Date(job.masking.lastStartedAt).getTime();
      const now = new Date().getTime();
      runningMs += (now - start);
    }

    card.innerHTML = `
      <div class="card-left">
        <div class="card-kp-row">
          <span class="card-kp">${job.kpNumber}</span>
          <span class="badge ${statusBadgeClass} text-xs">${job.masking.status}</span>
        </div>
        <span class="card-part">${job.partName} (${job.quantity} pcs)</span>
        <span class="card-op-info">Operator: ${job.masking.operatorName}</span>
      </div>
      <div class="card-right">
        <span class="card-time font-mono">${formatDuration(runningMs)}</span>
        <span class="text-xs text-muted">Active Run</span>
      </div>
    `;
    container.appendChild(card);
  });
}

// Timer sub-ticks runner
function startStateTimer() {
  if (timerIntervalId) clearInterval(timerIntervalId);
  
  timerIntervalId = setInterval(() => {
    // 1. Loop through all jobs to verify running ones and recalculate their running cards duration
    let isAnyJobRunning = false;
    jobs.forEach(job => {
      if (job.currentDepartment === "Masking" && job.masking.status === "In Progress") {
        isAnyJobRunning = true;
      }
    });

    // 2. If selected job is running, refresh the main digital screen
    if (selectedJobKp) {
      const activeJob = jobs.find(j => j.kpNumber === selectedJobKp);
      if (activeJob) {
        updateTimerReadout(activeJob);
        // Live update active operator stats if they are working
        updateOperatorLiveTimes();
      }
    }

    // 3. Keep running cards and panels updating
    renderActiveJobCards();
  }, 1000);
}

function updateTimerReadout(job) {
  const currentTimerDigits = document.getElementById("timer-cycle-current");
  const totalActiveDigits = document.getElementById("timer-total-active");

  if (!currentTimerDigits || !totalActiveDigits) return;

  let elapsedCurrent = 0;
  let totalActive = job.masking.activeTimeMs || 0;

  if (job.masking.status === "In Progress" && job.masking.lastStartedAt) {
    const start = new Date(job.masking.lastStartedAt).getTime();
    const now = new Date().getTime();
    elapsedCurrent = Math.max(0, now - start);
    totalActive += elapsedCurrent;
  }

  currentTimerDigits.textContent = formatDuration(elapsedCurrent);
  totalActiveDigits.textContent = formatDuration(totalActive);
}

// Live increment operators active metrics on running jobs
function updateOperatorLiveTimes() {
  const activeJob = jobs.find(j => j.kpNumber === selectedJobKp);
  if (!activeJob || activeJob.masking.status !== "In Progress") return;

  const op = operators.find(o => o.name === activeJob.masking.operatorName);
  if (op) {
    // Increment active time by 1s (1000ms)
    op.activeTimeMs = (op.activeTimeMs || 0) + 1000;
    
    // Periodically save state (e.g. every 5 seconds to reduce storage cycles)
    const secondCount = Math.floor(Date.now() / 1000);
    if (secondCount % 5 === 0) {
      saveState();
      renderOperatorRegistry();
    }
  }
}

// Module 4: Material Consumption Tracking
function renderMaterialConsumption() {
  const interfaceDiv = document.getElementById("material-tracking-interface");
  const noJobDiv = document.getElementById("no-material-job-selected");

  if (!selectedJobKp) {
    interfaceDiv.style.display = "none";
    noJobDiv.style.display = "flex";
    return;
  }

  const job = jobs.find(j => j.kpNumber === selectedJobKp);
  if (!job || job.currentDepartment !== "Masking") {
    interfaceDiv.style.display = "none";
    noJobDiv.style.display = "flex";
    return;
  }

  noJobDiv.style.display = "none";
  interfaceDiv.style.display = "block";

  document.getElementById("mat-active-kp").textContent = job.kpNumber;

  // Render Material Selection Dropdown inside the consumer
  // Preserve the currently selected value across re-renders
  const matSelect = document.getElementById("mat-add-select");
  const previousSelectedMat = matSelect.value;
  matSelect.innerHTML = "";
  materials.forEach(m => {
    const opt = document.createElement("option");
    opt.value = m.name;
    opt.textContent = `${m.name} (${m.type} - Batch: ${m.batch})`;
    matSelect.appendChild(opt);
  });
  // Restore previous selection if it still exists in the options
  if (previousSelectedMat) {
    const matchingOption = Array.from(matSelect.options).find(o => o.value === previousSelectedMat);
    if (matchingOption) matSelect.value = previousSelectedMat;
  }

  // Render Table Rows
  const tbody = document.getElementById("materials-tracking-rows");
  tbody.innerHTML = "";

  const jobMats = job.masking.materials || [];
  if (jobMats.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="text-center text-muted">No materials assigned to this job. Add one below.</td></tr>`;
  } else {
    jobMats.forEach((mat, idx) => {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td class="font-bold">${mat.name}</td>
        <td class="text-muted">${mat.type}</td>
        <td class="font-mono text-xs">${mat.batch}</td>
        <td class="font-mono">${mat.plannedQty}</td>
        <td>
          <div class="qty-adjust-container">
            <button type="button" class="btn-qty-adjust" onclick="adjustMaterialQty('${job.kpNumber}', ${idx}, -1)" ${job.masking.status === 'Completed' ? 'disabled' : ''}>-</button>
            <input type="number" step="0.01" min="0" 
              value="${mat.actualQty || 0}" 
              class="qty-adjust-input font-mono" 
              id="mat-actual-input-${idx}"
              onchange="updateJobMaterialActual('${job.kpNumber}', ${idx}, this.value)"
              ${job.masking.status === 'Completed' ? 'disabled' : ''}>
            <button type="button" class="btn-qty-adjust" onclick="adjustMaterialQty('${job.kpNumber}', ${idx}, 1)" ${job.masking.status === 'Completed' ? 'disabled' : ''}>+</button>
          </div>
        </td>
        <td><span class="badge badge-normal">${mat.unit}</span></td>
        <td>
          <button class="btn btn-danger btn-xs" 
            onclick="removeMaterialFromJob('${job.kpNumber}', ${idx})"
            ${job.masking.status === 'Completed' ? 'disabled' : ''} style="height: 60px; font-size: 16px;">Remove</button>
        </td>
      `;
      tbody.appendChild(tr);
    });
  }

  // Calculate Materials Summary metrics
  calculateMaterialSummaries(job);
}

function adjustMaterialQty(kpNumber, index, dir) {
  const job = jobs.find(j => j.kpNumber === kpNumber);
  if (job && job.masking.materials[index]) {
    const mat = job.masking.materials[index];
    let step = 0.1;
    if (mat.unit.toLowerCase() === "gram" || mat.unit.toLowerCase() === "g" || mat.unit.toLowerCase() === "pc" || mat.unit.toLowerCase() === "pcs") {
      step = 10;
    }
    const currentVal = parseFloat(mat.actualQty) || 0;
    let newVal = currentVal + (dir * step);
    if (newVal < 0) newVal = 0;
    
    // Round to 2 decimals
    newVal = Math.round(newVal * 100) / 100;
    
    // Update local state immediately for instant UI feedback
    mat.actualQty = newVal;
    renderMaterialConsumption();
    
    // Then persist to backend in background
    updateJobMaterialActual(kpNumber, index, newVal);
  }
}

function calculateMaterialSummaries(job) {
  const jobMats = job.masking.materials || [];
  let totalKg = 0;
  let summaryParts = job.quantity || 1;

  jobMats.forEach(m => {
    let actualVal = parseFloat(m.actualQty) || 0;
    if (m.unit.toLowerCase() === "gram" || m.unit.toLowerCase() === "g") {
      actualVal = actualVal / 1000;
    }
    totalKg += actualVal;
  });

  const usagePerPart = totalKg / summaryParts;

  document.getElementById("calc-total-used").textContent = `${totalKg.toFixed(3)} KG`;
  document.getElementById("calc-usage-part").textContent = `${usagePerPart.toFixed(3)} KG/pc`;
}

async function updateJobMaterialActual(kpNumber, index, val) {
  const job = jobs.find(j => j.kpNumber === kpNumber);
  if (job && job.masking.materials[index]) {
    const floatVal = parseFloat(val);
    const mat = job.masking.materials[index];
    const actualQty = isNaN(floatVal) ? 0 : floatVal;

    // Update local state immediately so the UI stays responsive
    mat.actualQty = actualQty;
    calculateMaterialSummaries(job);
    renderMaterialConsumption();

    // Debounce backend sync requests to avoid lock timeout exceptions
    const timerKey = `${kpNumber}_${index}`;
    if (materialSyncTimers[timerKey]) {
      clearTimeout(materialSyncTimers[timerKey]);
    }

    materialSyncTimers[timerKey] = setTimeout(async () => {
      delete materialSyncTimers[timerKey];

      const payload = {
        type: "ADD_MATERIAL_CONSUMPTION",
        kpNo: kpNumber,
        stage: "Masking",
        materialName: mat.name,
        materialType: mat.type,
        batch: mat.batch,
        unit: mat.unit,
        plannedQty: mat.plannedQty,
        actualQty: actualQty,
        operatorName: getLoggedUser().name
      };

      try {
        await sendBackendPost(payload);
        console.log("Material qty synced to backend:", mat.name, actualQty);
      } catch (err) {
        console.error("Failed to sync material qty to backend:", err);
      }
    }, 1000); // 1-second debounce delay
  }
}

async function removeMaterialFromJob(kpNumber, index) {
  const job = jobs.find(j => j.kpNumber === kpNumber);
  if (job && job.masking.materials[index]) {
    const mat = job.masking.materials[index];
    const payload = {
      type: "DELETE_MATERIAL_CONSUMPTION",
      kpNo: kpNumber,
      stage: "Masking",
      materialName: mat.name,
      operatorName: getLoggedUser().name
    };

    // Optimistic UI mutation
    job.masking.materials.splice(index, 1);
    renderMaterialConsumption();
    renderAll();

    // Background sync
    pendingSyncCount++;
    sendBackendPost(payload)
      .then(() => {
        pendingSyncCount--;
        if (pendingSyncCount === 0) {
          return loadState().then(() => renderAll());
        }
      })
      .catch(err => {
        pendingSyncCount--;
        console.error("Failed to sync material deletion:", err);
        if (pendingSyncCount === 0) {
          return loadState().then(() => renderAll());
        }
      });
  }
}

async function addMaterialToJob() {
  if (!selectedJobKp) return;
  const job = jobs.find(j => j.kpNumber === selectedJobKp);
  if (!job) return;

  const matName = document.getElementById("mat-add-select").value;
  const plannedQty = parseFloat(document.getElementById("mat-add-qty").value);

  if (isNaN(plannedQty) || plannedQty <= 0) {
    alert("Please enter a valid planned quantity.");
    return;
  }

  const baseMat = materials.find(m => m.name === matName);
  if (baseMat) {
    const payload = {
      type: "ADD_MATERIAL_CONSUMPTION",
      kpNo: selectedJobKp,
      stage: "Masking",
      materialName: baseMat.name,
      materialType: baseMat.type,
      batch: baseMat.batch,
      unit: baseMat.unit,
      plannedQty: plannedQty,
      actualQty: 0,
      operatorName: getLoggedUser().name
    };

    // Optimistic UI mutation
    const newMat = {
      name: baseMat.name,
      type: baseMat.type,
      batch: baseMat.batch,
      unit: baseMat.unit,
      plannedQty: plannedQty,
      actualQty: 0
    };
    job.masking.materials = job.masking.materials || [];
    job.masking.materials.push(newMat);

    document.getElementById("mat-add-qty").value = "";
    renderMaterialConsumption();
    renderAll();

    // Background sync
    pendingSyncCount++;
    sendBackendPost(payload)
      .then(() => {
        pendingSyncCount--;
        if (pendingSyncCount === 0) {
          return loadState().then(() => renderAll());
        }
      })
      .catch(err => {
        pendingSyncCount--;
        console.error("Failed to sync material addition:", err);
        if (pendingSyncCount === 0) {
          return loadState().then(() => renderAll());
        }
      });
  }
}


// Module 9: Hold Management
function renderHoldManagementPanel() {
  const interfaceDiv = document.getElementById("hold-controls-interface");
  const noJobDiv = document.getElementById("no-hold-job-selected");

  if (!selectedJobKp) {
    interfaceDiv.style.display = "none";
    noJobDiv.style.display = "flex";
    return;
  }

  const job = jobs.find(j => j.kpNumber === selectedJobKp);
  if (!job || job.currentDepartment !== "Masking") {
    interfaceDiv.style.display = "none";
    noJobDiv.style.display = "flex";
    return;
  }

  noJobDiv.style.display = "none";
  interfaceDiv.style.display = "block";

  const holdStatusLbl = document.getElementById("hold-status-lbl");
  holdStatusLbl.className = "badge";

  const triggerForm = document.getElementById("hold-trigger-form");
  const resumeSection = document.getElementById("hold-resume-section");
  const holdTimeLog = document.getElementById("hold-time-log");

  if (job.masking.status === "Hold") {
    holdStatusLbl.classList.add("badge-hold");
    holdStatusLbl.textContent = "PAUSED (HOLD)";
    triggerForm.style.display = "none";
    resumeSection.style.display = "block";

    // Show hold timestamps
    const lastHold = job.masking.holdHistory[job.masking.holdHistory.length - 1];
    if (lastHold) {
      holdTimeLog.innerHTML = `Job put on hold: ${new Date(lastHold.holdTime).toLocaleTimeString()}<br>Reason: ${lastHold.reason}`;
    }
  } else {
    holdStatusLbl.classList.add("badge-progress");
    holdStatusLbl.textContent = job.masking.status;
    triggerForm.style.display = "block";
    resumeSection.style.display = "none";
    holdTimeLog.textContent = "";

    // Set up reason button click listeners
    const reasonContainer = document.getElementById("hold-reason-buttons");
    if (reasonContainer) {
      reasonContainer.querySelectorAll(".touch-select-btn").forEach(btn => {
        const reasonVal = btn.getAttribute("data-reason");
        
        // highlight active state
        if (reasonVal === selectedHoldReason) {
          btn.classList.add("active");
        } else {
          btn.classList.remove("active");
        }

        btn.onclick = () => {
          reasonContainer.querySelectorAll(".touch-select-btn").forEach(b => b.classList.remove("active"));
          btn.classList.add("active");
          selectedHoldReason = reasonVal;
        };
      });
    }
  }
}

async function submitHoldJob() {
  if (!selectedJobKp) return;
  const job = jobs.find(j => j.kpNumber === selectedJobKp);
  if (!job || job.masking.status !== "In Progress") {
    alert("Job must be actively running in progress to place it on hold.");
    return;
  }

  if (!selectedHoldReason) {
    alert("Please select a hold reason by tapping one of the reason buttons first.");
    return;
  }

  const notes = document.getElementById("hold-notes").value;
  const now = new Date();

  // 1. Calculate and store elapsed running duration up to this pause point
  let elapsed = 0;
  if (job.masking.lastStartedAt) {
    elapsed = now.getTime() - new Date(job.masking.lastStartedAt).getTime();
  }
  const finalActiveTimeMs = (job.masking.activeTimeMs || 0) + elapsed;

  // 2. Build Hold Record
  const newHoldRecord = {
    holdTime: now.toISOString(),
    resumeTime: null,
    reason: selectedHoldReason,
    notes: notes
  };
  const updatedHoldHistory = [...(job.masking.holdHistory || []), newHoldRecord];

  const payload = {
    type: "PAUSE_CYCLE",
    kpNo: selectedJobKp,
    stage: "Masking",
    operatorName: getLoggedUser().name,
    activeTimeMs: finalActiveTimeMs,
    holdHistory: updatedHoldHistory,
    holdReason: selectedHoldReason
  };

  // Optimistic UI mutation
  job.masking.status = "Hold";
  job.masking.activeTimeMs = finalActiveTimeMs;
  job.masking.lastPausedAt = now.toISOString();
  job.masking.holdHistory = updatedHoldHistory;

  // Clear selection
  selectedHoldReason = null;
  const reasonContainer = document.getElementById("hold-reason-buttons");
  if (reasonContainer) {
    reasonContainer.querySelectorAll(".touch-select-btn").forEach(b => b.classList.remove("active"));
  }
  document.getElementById("hold-notes").value = "";

  renderAll();

  // Background sync
  pendingSyncCount++;
  sendBackendPost(payload)
    .then(() => {
      pendingSyncCount--;
      if (pendingSyncCount === 0) {
        return loadState().then(() => renderAll());
      }
    })
    .catch(err => {
      pendingSyncCount--;
      console.error("Failed to sync hold action:", err);
      if (pendingSyncCount === 0) {
        return loadState().then(() => renderAll());
      }
    });
}

async function submitResumeJob() {
  if (!selectedJobKp) return;
  const job = jobs.find(j => j.kpNumber === selectedJobKp);
  if (!job || job.masking.status !== "Hold") return;

  const now = new Date();
  const updatedHoldHistory = [...(job.masking.holdHistory || [])];
  if (updatedHoldHistory.length > 0) {
    updatedHoldHistory[updatedHoldHistory.length - 1].resumeTime = now.toISOString();
  }

  const payload = {
    type: "RESUME_CYCLE",
    kpNo: selectedJobKp,
    stage: "Masking",
    operatorName: getLoggedUser().name,
    holdHistory: updatedHoldHistory
  };

  // Optimistic UI mutation
  job.masking.status = "In Progress";
  job.masking.lastStartedAt = now.toISOString();
  job.masking.holdHistory = updatedHoldHistory;

  renderAll();

  // Background sync
  pendingSyncCount++;
  sendBackendPost(payload)
    .then(() => {
      pendingSyncCount--;
      if (pendingSyncCount === 0) {
        return loadState().then(() => renderAll());
      }
    })
    .catch(err => {
      pendingSyncCount--;
      console.error("Failed to sync resume action:", err);
      if (pendingSyncCount === 0) {
        return loadState().then(() => renderAll());
      }
    });
}


// Module 5: Cycle Tracking Chronology
function renderCycleChronology() {
  const displayDiv = document.getElementById("cycle-tracking-display");
  const noJobDiv = document.getElementById("no-cycle-job-selected");

  if (!selectedJobKp) {
    displayDiv.style.display = "none";
    noJobDiv.style.display = "flex";
    return;
  }

  const job = jobs.find(j => j.kpNumber === selectedJobKp);
  if (!job || job.currentDepartment !== "Masking") {
    displayDiv.style.display = "none";
    noJobDiv.style.display = "flex";
    return;
  }

  noJobDiv.style.display = "none";
  displayDiv.style.display = "block";

  document.getElementById("cycle-track-kp").textContent = job.kpNumber;

  const startT = job.masking.startTime ? new Date(job.masking.startTime).toLocaleTimeString() : "--:--:--";
  const endT = job.masking.endTime ? new Date(job.masking.endTime).toLocaleTimeString() : "UNDER OPERATION";
  
  document.getElementById("cycle-track-start").textContent = startT;
  document.getElementById("cycle-track-end").textContent = endT;

  // Duration
  let durationMs = job.masking.durationMs || 0;
  if (job.masking.status === "In Progress" && job.masking.lastStartedAt) {
    durationMs = (job.masking.activeTimeMs || 0) + (Date.now() - new Date(job.masking.lastStartedAt).getTime());
  } else if (job.masking.status === "Hold") {
    durationMs = job.masking.activeTimeMs || 0;
  }

  document.getElementById("cycle-track-duration").textContent = formatDuration(durationMs);

  // Render hold events
  const holdList = document.getElementById("cycle-track-hold-events");
  holdList.innerHTML = "";

  const history = job.masking.holdHistory || [];
  if (history.length === 0) {
    holdList.innerHTML = `<div class="text-muted">No hold interruptions logged.</div>`;
  } else {
    history.forEach(item => {
      const holdTimeStr = new Date(item.holdTime).toLocaleTimeString();
      const resumeTimeStr = item.resumeTime ? new Date(item.resumeTime).toLocaleTimeString() : "PENDING";
      
      const div = document.createElement("div");
      div.className = "hold-log-item";
      div.innerHTML = `
        <span><strong>${item.reason}</strong> (${item.notes || 'No remarks'})</span>
        <span>Hold: ${holdTimeStr} | Resume: ${resumeTimeStr}</span>
      `;
      holdList.appendChild(div);
    });
  }
}

// Module 10: Operator Management Registry
function renderOperatorRegistry() {
  const tbody = document.getElementById("operators-table-body");
  tbody.innerHTML = "";

  operators.forEach(op => {
    // Sum active hours
    const hours = (op.activeTimeMs / (1000 * 60 * 60)).toFixed(2);
    
    tr = document.createElement("tr");
    tr.innerHTML = `
      <td><strong>${op.name}</strong></td>
      <td class="font-mono">${op.shift}</td>
      <td class="font-mono text-center">${op.jobsAssigned}</td>
      <td class="font-mono text-center text-green">${op.jobsCompleted}</td>
      <td class="font-mono text-cyan">${hours} Hours</td>
    `;
    tbody.appendChild(tr);
  });
}

// Module 8: Job History Record
function renderJobHistory() {
  const tbody = document.getElementById("job-history-list");
  tbody.innerHTML = "";

  const histKp = document.getElementById("hist-filter-kp").value.toLowerCase();
  const histCust = document.getElementById("hist-filter-customer").value.toLowerCase();
  const histOp = document.getElementById("hist-filter-operator").value.toLowerCase();
  const histProc = document.getElementById("hist-filter-process").value;

  // History contains completed jobs or jobs that have progressed past masking
  const completedJobs = jobs.filter(j => {
    if (j.masking.status !== "Completed") return false;

    if (histKp && !j.kpNumber.toLowerCase().includes(histKp)) return false;
    if (histCust && !j.customer.toLowerCase().includes(histCust)) return false;
    if (histOp && !j.masking.operatorName.toLowerCase().includes(histOp)) return false;
    if (histProc && j.processType !== histProc) return false;

    return true;
  });

  if (completedJobs.length === 0) {
    tbody.innerHTML = `<tr><td colspan="11" class="text-center text-muted">No completed jobs found in the logs.</td></tr>`;
    return;
  }

  completedJobs.forEach(job => {
    const tr = document.createElement("tr");

    // Format start/end times
    const startStr = job.masking.startTime ? new Date(job.masking.startTime).toLocaleTimeString() : "--:--:--";
    const endStr = job.masking.endTime ? new Date(job.masking.endTime).toLocaleTimeString() : "--:--:--";
    const durStr = formatDuration(job.masking.durationMs);

    // Format material quantities
    const matStrings = job.masking.materials.map(m => `${m.name}: ${m.actualQty} ${m.unit}`);
    const matCell = matStrings.length > 0 ? matStrings.join("<br>") : "None";

    tr.innerHTML = `
      <td class="font-mono font-bold text-cyan">${job.kpNumber}</td>
      <td>${job.partName}</td>
      <td>${job.customer}</td>
      <td class="font-mono">${job.quantity}</td>
      <td>${job.masking.operatorName}</td>
      <td class="font-mono">${job.masking.shift}</td>
      <td class="font-mono text-xs">${startStr}</td>
      <td class="font-mono text-xs">${endStr}</td>
      <td class="font-mono text-cyan">${durStr}</td>
      <td class="text-muted text-xs">${matCell}</td>
      <td><span class="badge badge-completed">Completed</span></td>
    `;
    tbody.appendChild(tr);
  });
}

// 10. TAB VIEW: SPRAYING DASHBOARD (Integrated React console in iframe)
function renderSprayingDashboard() {
  const sprayingIframe = document.getElementById("spraying-iframe");
  if (sprayingIframe && sprayingIframe.contentWindow) {
    sprayingIframe.contentWindow.dispatchEvent(new CustomEvent("refresh-spraying-data"));
  }
}

// 11. TAB VIEW: AUDIT LOG VIEWER
function renderAuditLogs() {
  const tbody = document.getElementById("audit-logs-table-body");
  if (!tbody) return;

  tbody.innerHTML = "";

  if (auditLogs.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" class="text-center text-muted">No logs recorded in audit logger.</td></tr>`;
    return;
  }

  auditLogs.forEach(log => {
    const tr = document.createElement("tr");
    const formattedTime = new Date(log.timestamp).toLocaleTimeString();
    
    let actionColorClass = "";
    if (log.action.includes("Completed")) actionColorClass = "text-green";
    else if (log.action.includes("Paused") || log.action.includes("Hold") || log.action.includes("Alert")) actionColorClass = "text-red";
    else if (log.action.includes("Started")) actionColorClass = "text-blue";

    // Format role for display
    const displayRole = (log.role || "System").replace('_', ' ').toUpperCase();

    tr.innerHTML = `
      <td class="text-muted font-mono" style="width: 120px;">${formattedTime}</td>
      <td><strong>${log.user}</strong></td>
      <td><span class="badge badge-normal" style="font-size:9px;">${displayRole}</span></td>
      <td>${log.department}</td>
      <td class="font-mono text-cyan">${log.kpNumber}</td>
      <td class="${actionColorClass}">${log.action}</td>
    `;
    tbody.appendChild(tr);
  });
}

// 12. ACTIVE OPERATION STATE TRANSITIONS & TIMER WORKFLOW ACTIONS
function openAssignModal(kpNumber) {
  const modal = document.getElementById("modal-assign-operator");
  const kpDisplay = document.getElementById("modal-kp-display");
  const opButtonsContainer = document.getElementById("modal-operator-buttons");
  
  kpDisplay.textContent = kpNumber;

  // Set default selection from header selects
  const logged = getLoggedUser();
  selectedOperatorName = logged.name;
  selectedShiftName = logged.shift;

  // Render Operator Touch Buttons
  opButtonsContainer.innerHTML = "";
  operators.forEach(op => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "touch-select-btn";
    if (op.name === selectedOperatorName) {
      btn.classList.add("active");
    }
    btn.textContent = op.name;
    btn.addEventListener("click", () => {
      opButtonsContainer.querySelectorAll(".touch-select-btn").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      selectedOperatorName = op.name;
    });
    opButtonsContainer.appendChild(btn);
  });

  // Shift Buttons highlights
  const shiftContainer = document.getElementById("modal-shift-buttons");
  shiftContainer.querySelectorAll(".touch-select-btn").forEach(btn => {
    const shiftVal = btn.getAttribute("data-shift");
    if (shiftVal === selectedShiftName) {
      btn.classList.add("active");
    } else {
      btn.classList.remove("active");
    }
    
    btn.onclick = () => {
      shiftContainer.querySelectorAll(".touch-select-btn").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      selectedShiftName = shiftVal;
    };
  });

  modal.classList.add("active");
}

function closeAssignModal() {
  document.getElementById("modal-assign-operator").classList.remove("active");
}

function selectActiveJob(kpNumber) {
  selectedJobKp = kpNumber;
  renderMaskingDashboard();
}

async function startMaskingCycle(kpNumber, opName, shiftName) {
  const now = new Date().toISOString();
  const payload = {
    type: "START_CYCLE",
    kpNo: kpNumber,
    stage: "Masking",
    operatorName: opName,
    shift: shiftName,
    startTime: now,
    holdHistory: []
  };

  // Optimistic UI mutation
  const job = jobs.find(j => j.kpNumber === kpNumber);
  if (job) {
    job.masking = job.masking || {};
    job.masking.status = "In Progress";
    job.masking.operatorName = opName;
    job.masking.shift = shiftName;
    job.masking.startTime = now;
    job.masking.lastStartedAt = now;
    job.masking.holdHistory = [];
    job.masking.activeTimeMs = 0;
  }

  selectedJobKp = kpNumber;
  closeAssignModal();
  switchToSubtab("masking-subtab-active");
  renderAll();

  // Background sync
  pendingSyncCount++;
  sendBackendPost(payload)
    .then(() => {
      pendingSyncCount--;
      if (pendingSyncCount === 0) {
        return loadState().then(() => renderAll());
      }
    })
    .catch(err => {
      pendingSyncCount--;
      console.error("Failed to sync start cycle:", err);
      if (pendingSyncCount === 0) {
        return loadState().then(() => renderAll());
      }
    });
}

function pauseMaskingCycle() {
  submitHoldJob();
}

function resumeMaskingCycle() {
  submitResumeJob();
}

// END MASKING CYCLE (OPENS COMPLETION MODAL)
function endMaskingCycle() {
  if (!selectedJobKp) return;
  const job = jobs.find(j => j.kpNumber === selectedJobKp);
  if (!job) return;

  // Confirm materials validation
  let missingActuals = false;
  job.masking.materials.forEach(mat => {
    if (mat.actualQty === 0 || mat.actualQty === "0" || isNaN(parseFloat(mat.actualQty))) {
      missingActuals = true;
    }
  });

  if (missingActuals) {
    if (!confirm("One or more material line items have actual quantity equal to zero. Do you want to submit anyway?")) {
      return;
    }
  }

  // Open the Complete Masking Modal
  const modal = document.getElementById("modal-complete-masking");
  document.getElementById("modal-complete-kp-display").textContent = job.kpNumber;
  
  // Set default next process from the static dropdown value or default to Spraying
  const staticSelect = document.getElementById("masking-next-process");
  const defaultNext = staticSelect ? staticSelect.value : "Spraying";
  document.getElementById("masking-complete-next-process").value = defaultNext;

  modal.classList.add("active");
}

function closeCompleteMaskingModal() {
  document.getElementById("modal-complete-masking").classList.remove("active");
}

async function submitCompleteMasking(e) {
  if (e) e.preventDefault();
  if (!selectedJobKp) return;
  const job = jobs.find(j => j.kpNumber === selectedJobKp);
  if (!job) return;

  const now = new Date();
  
  // Calculate final elapsed runtime before stopping
  let finalActiveMs = job.masking.activeTimeMs || 0;
  if (job.masking.status === "In Progress" && job.masking.lastStartedAt) {
    finalActiveMs += (now.getTime() - new Date(job.masking.lastStartedAt).getTime());
  }

  // Get next process from complete modal
  const nextDept = document.getElementById("masking-complete-next-process").value || "Spraying";

  const payload = {
    type: "END_CYCLE",
    kpNo: selectedJobKp,
    stage: "Masking",
    operatorName: job.masking.operatorName || getLoggedUser().name,
    endTime: now.toISOString(),
    activeTimeMs: finalActiveMs,
    nextStage: nextDept,
    holdHistory: job.masking.holdHistory || []
  };

  // Optimistic UI mutation
  job.masking.status = "Completed";
  job.masking.endTime = now.toISOString();
  job.masking.durationMs = finalActiveMs;
  
  transitionToStage(job, nextDept, job.masking.operatorName || getLoggedUser().name);

  // Refresh spraying iframe if active
  const sprayingIframe = document.getElementById("spraying-iframe");
  if (sprayingIframe && sprayingIframe.contentWindow) {
    sprayingIframe.contentWindow.dispatchEvent(new CustomEvent("refresh-spraying-data"));
  }

  selectedJobKp = null;
  closeCompleteMaskingModal();
  renderAll();

  // Background sync
  pendingSyncCount++;
  sendBackendPost(payload)
    .then(() => {
      pendingSyncCount--;
      // Force refreshing spraying iframe once backend has finalized the stage change
      if (sprayingIframe && sprayingIframe.contentWindow) {
        sprayingIframe.contentWindow.dispatchEvent(new CustomEvent("refresh-spraying-data"));
      }
      if (pendingSyncCount === 0) {
        return loadState().then(() => renderAll());
      }
    })
    .catch(err => {
      pendingSyncCount--;
      console.error("Failed to sync completed masking cycle:", err);
      if (pendingSyncCount === 0) {
        return loadState().then(() => renderAll());
      }
    });
}


// ==================== STAGE DASHBOARDS & USER MANAGEMENT (NEW STAGES & CRUD) ====================

function renderGrindingDashboard() {
  const tbody = document.getElementById("grinding-queue-list");
  if (!tbody) return;
  tbody.innerHTML = "";
  
  const grindingJobs = jobs.filter(j => j.currentDepartment === "Grinding");
  if (grindingJobs.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="text-center text-muted">No components in grinding stage.</td></tr>`;
    return;
  }
  
  const isReadOnly = (currentUser && currentUser.role === 'hr_admin');
  
  grindingJobs.forEach(job => {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td class="font-mono font-bold text-cyan">${job.kpNumber}</td>
      <td>${job.partName}</td>
      <td>${job.customer}</td>
      <td class="font-mono">${job.quantity}</td>
      <td><span class="badge badge-pending">Grinding Pending</span></td>
      <td>${job.priority}</td>
      <td>
        <select id="grinding-next-stage-${job.kpNumber}" class="form-input select-sm" style="display:inline-block; width:auto; margin-right:5px; height:30px; padding:2px 5px; font-size:12px;" ${isReadOnly ? 'disabled style="display:none;"' : ''}>
          <option value="Inspection">Inspection</option>
          <option value="Masking">Masking</option>
          <option value="Spraying">Spraying</option>
          <option value="Grinding">Grinding</option>
          <option value="Polishing" selected>Polishing</option>
          <option value="Final Inspection">Final Inspection</option>
          <option value="Dispatch">Dispatch</option>
        </select>
        <button class="btn btn-success btn-xs" onclick="progressGrindingJob('${job.kpNumber}')" ${isReadOnly ? 'disabled style="display:none;"' : ''}>Complete Grinding</button>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

async function progressGrindingJob(kpNumber) {
  const job = jobs.find(j => j.kpNumber === kpNumber);
  if (job) {
    const selectEl = document.getElementById(`grinding-next-stage-${kpNumber}`);
    const nextDept = selectEl ? selectEl.value : "Polishing";
    
    const payload = {
      type: "END_CYCLE",
      kpNo: kpNumber,
      stage: "Grinding",
      operatorName: getLoggedUser().name,
      endTime: new Date().toISOString(),
      activeTimeMs: 0,
      nextStage: nextDept
    };
    
    // Optimistic UI mutation
    transitionToStage(job, nextDept, getLoggedUser().name);
    renderAll();

    // Background sync
    pendingSyncCount++;
    sendBackendPost(payload)
      .then(() => {
        pendingSyncCount--;
        if (pendingSyncCount === 0) {
          return loadState().then(() => renderAll());
        }
      })
      .catch(err => {
        pendingSyncCount--;
        console.error("Failed to sync grinding progression:", err);
        if (pendingSyncCount === 0) {
          return loadState().then(() => renderAll());
        }
      });
  }
}

function renderPolishingDashboard() {
  const tbody = document.getElementById("polishing-queue-list");
  if (!tbody) return;
  tbody.innerHTML = "";
  
  const polishingJobs = jobs.filter(j => j.currentDepartment === "Polishing");
  if (polishingJobs.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="text-center text-muted">No components in polishing stage.</td></tr>`;
    return;
  }
  
  const isReadOnly = (currentUser && currentUser.role === 'hr_admin');
  
  polishingJobs.forEach(job => {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td class="font-mono font-bold text-cyan">${job.kpNumber}</td>
      <td>${job.partName}</td>
      <td>${job.customer}</td>
      <td class="font-mono">${job.quantity}</td>
      <td><span class="badge badge-pending">Polishing Pending</span></td>
      <td>${job.priority}</td>
      <td>
        <select id="polishing-next-stage-${job.kpNumber}" class="form-input select-sm" style="display:inline-block; width:auto; margin-right:5px; height:30px; padding:2px 5px; font-size:12px;" ${isReadOnly ? 'disabled style="display:none;"' : ''}>
          <option value="Inspection">Inspection</option>
          <option value="Masking">Masking</option>
          <option value="Spraying">Spraying</option>
          <option value="Grinding">Grinding</option>
          <option value="Polishing">Polishing</option>
          <option value="Final Inspection" selected>Final Inspection</option>
          <option value="Dispatch">Dispatch</option>
        </select>
        <button class="btn btn-success btn-xs" onclick="progressPolishingJob('${job.kpNumber}')" ${isReadOnly ? 'disabled style="display:none;"' : ''}>Complete Polishing</button>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

async function progressPolishingJob(kpNumber) {
  const job = jobs.find(j => j.kpNumber === kpNumber);
  if (job) {
    const selectEl = document.getElementById(`polishing-next-stage-${kpNumber}`);
    const nextDept = selectEl ? selectEl.value : "Final Inspection";
    
    const payload = {
      type: "END_CYCLE",
      kpNo: kpNumber,
      stage: "Polishing",
      operatorName: getLoggedUser().name,
      endTime: new Date().toISOString(),
      activeTimeMs: 0,
      nextStage: nextDept
    };
    
    // Optimistic UI mutation
    transitionToStage(job, nextDept, getLoggedUser().name);
    renderAll();

    // Background sync
    pendingSyncCount++;
    sendBackendPost(payload)
      .then(() => {
        pendingSyncCount--;
        if (pendingSyncCount === 0) {
          return loadState().then(() => renderAll());
        }
      })
      .catch(err => {
        pendingSyncCount--;
        console.error("Failed to sync polishing progression:", err);
        if (pendingSyncCount === 0) {
          return loadState().then(() => renderAll());
        }
      });
  }
}

function renderFinalInspectionDashboard() {
  const tbody = document.getElementById("final-inspection-queue-list");
  if (!tbody) return;
  tbody.innerHTML = "";
  
  const finalJobs = jobs.filter(j => j.currentDepartment === "Final Inspection");
  if (finalJobs.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="text-center text-muted">No components in final inspection queue.</td></tr>`;
    return;
  }
  
  const isReadOnly = (currentUser && currentUser.role === 'hr_admin');
  
  finalJobs.forEach(job => {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td class="font-mono font-bold text-cyan">${job.kpNumber}</td>
      <td>${job.partName}</td>
      <td>${job.customer}</td>
      <td class="font-mono">${job.quantity}</td>
      <td><span class="badge badge-pending">QA Review Pending</span></td>
      <td>${job.priority}</td>
      <td>
        <select id="final-inspection-next-stage-${job.kpNumber}" class="form-input select-sm" style="display:inline-block; width:auto; margin-right:5px; height:30px; padding:2px 5px; font-size:12px;" ${isReadOnly ? 'disabled style="display:none;"' : ''}>
          <option value="Inspection">Inspection</option>
          <option value="Masking">Masking</option>
          <option value="Spraying">Spraying</option>
          <option value="Grinding">Grinding</option>
          <option value="Polishing">Polishing</option>
          <option value="Final Inspection">Final Inspection</option>
          <option value="Dispatch" selected>Dispatch</option>
        </select>
        <button class="btn btn-success btn-xs" onclick="progressFinalInspectionJob('${job.kpNumber}')" ${isReadOnly ? 'disabled style="display:none;"' : ''}>Approve QA & Close</button>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

async function progressFinalInspectionJob(kpNumber) {
  const job = jobs.find(j => j.kpNumber === kpNumber);
  if (job) {
    const selectEl = document.getElementById(`final-inspection-next-stage-${kpNumber}`);
    const nextDept = selectEl ? selectEl.value : "Dispatch";
    
    const payload = {
      type: "END_CYCLE",
      kpNo: kpNumber,
      stage: "Final Inspection",
      operatorName: getLoggedUser().name,
      endTime: new Date().toISOString(),
      activeTimeMs: 0,
      nextStage: nextDept
    };
    
    // Optimistic UI mutation
    transitionToStage(job, nextDept, getLoggedUser().name);
    renderAll();

    // Background sync
    pendingSyncCount++;
    sendBackendPost(payload)
      .then(() => {
        pendingSyncCount--;
        if (pendingSyncCount === 0) {
          return loadState().then(() => renderAll());
        }
      })
      .catch(err => {
        pendingSyncCount--;
        console.error("Failed to sync final inspection progression:", err);
        if (pendingSyncCount === 0) {
          return loadState().then(() => renderAll());
        }
      });
  }
}

function renderDispatchDashboard() {
  const tbody = document.getElementById("dispatch-queue-list");
  if (!tbody) return;
  tbody.innerHTML = "";
  
  const dispatchJobs = jobs.filter(j => j.currentDepartment === "Dispatch");
  if (dispatchJobs.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="text-center text-muted">No components ready for dispatch.</td></tr>`;
    return;
  }
  
  const isReadOnly = (currentUser && (currentUser.role === 'hr_admin' || currentUser.role === 'quality_admin'));
  
  dispatchJobs.forEach(job => {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td class="font-mono font-bold text-cyan">${job.kpNumber}</td>
      <td>${job.partName}</td>
      <td>${job.customer}</td>
      <td class="font-mono">${job.quantity}</td>
      <td><span class="badge badge-completed">Ready for Dispatch</span></td>
      <td>${job.priority}</td>
      <td>
        <select id="dispatch-next-stage-${job.kpNumber}" class="form-input select-sm" style="display:inline-block; width:auto; margin-right:5px; height:30px; padding:2px 5px; font-size:12px;" ${isReadOnly ? 'disabled style="display:none;"' : ''}>
          <option value="Inspection">Inspection</option>
          <option value="Masking">Masking</option>
          <option value="Spraying">Spraying</option>
          <option value="Grinding">Grinding</option>
          <option value="Polishing">Polishing</option>
          <option value="Final Inspection">Final Inspection</option>
          <option value="Dispatch">Dispatch</option>
          <option value="Dispatched" selected>Dispatched (Complete)</option>
        </select>
        <button class="btn btn-success btn-xs" onclick="progressDispatchJob('${job.kpNumber}')" ${isReadOnly ? 'disabled style="display:none;"' : ''}>Dispatch Job</button>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

async function progressDispatchJob(kpNumber) {
  const job = jobs.find(j => j.kpNumber === kpNumber);
  if (job) {
    const selectEl = document.getElementById(`dispatch-next-stage-${kpNumber}`);
    const nextDept = selectEl ? selectEl.value : "Dispatched";
    
    const payload = {
      type: "END_CYCLE",
      kpNo: kpNumber,
      stage: "Dispatch",
      operatorName: getLoggedUser().name,
      endTime: new Date().toISOString(),
      activeTimeMs: 0,
      nextStage: nextDept
    };
    
    // Optimistic UI mutation
    transitionToStage(job, nextDept, getLoggedUser().name);
    if (nextDept === "Dispatched") {
      job.status = "Completed";
    }
    renderAll();

    // Background sync
    pendingSyncCount++;
    sendBackendPost(payload)
      .then(() => {
        pendingSyncCount--;
        if (pendingSyncCount === 0) {
          return loadState().then(() => renderAll());
        }
      })
      .catch(err => {
        pendingSyncCount--;
        console.error("Failed to sync dispatch progression:", err);
        if (pendingSyncCount === 0) {
          return loadState().then(() => renderAll());
        }
      });
  }
}

// User Management Renderer (Super Admin only)
function renderUserManagement() {
  const tbody = document.getElementById("user-management-table-body");
  if (!tbody) return;
  tbody.innerHTML = "";
  
  const users = MOCK_DB.getUsers();
  if (users.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" class="text-center text-muted">No registered users in system.</td></tr>`;
    return;
  }
  
  users.forEach(user => {
    const tr = document.createElement("tr");
    const statusText = user.active ? "Active" : "Suspended";
    const badgeClass = user.active ? "badge-completed" : "badge-hold";
    
    // Prevent Super Admin from modifying themselves
    const isSelf = currentUser && currentUser.email.toLowerCase() === user.email.toLowerCase();
    
    tr.innerHTML = `
      <td><strong>${user.email}</strong></td>
      <td><span class="badge badge-normal">${user.role.replace('_', ' ').toUpperCase()}</span></td>
      <td>${user.department}</td>
      <td><span class="badge ${badgeClass}">${statusText}</span></td>
      <td>
        <button class="btn btn-warning btn-xs" onclick="toggleUserStatus('${user.uid}')" ${isSelf ? 'disabled style="opacity: 0.5; cursor: not-allowed;"' : ''}>
          ${user.active ? 'Disable' : 'Enable'}
        </button>
        <button class="btn btn-danger btn-xs" onclick="deleteUser('${user.uid}')" ${isSelf ? 'disabled style="opacity: 0.5; cursor: not-allowed;"' : ''}>
          Delete
        </button>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

async function toggleUserStatus(uid) {
  const users = MOCK_DB.getUsers();
  const user = users.find(u => u.uid === uid);
  if (user) {
    user.active = !user.active;
    MOCK_DB.saveUsers(users);
    
    // Audit log
    createAuditLog(currentUser.email, null, `Changed status of user '${user.email}' to ${user.active ? 'Enabled' : 'Disabled'}`);
    
    // If we are in live firebase mode, sync user status
    const isMock = !firebaseConfig.apiKey || firebaseConfig.apiKey.includes("YOUR_FIREBASE_") || localStorage.getItem("psp_auth_mock") === "true";
    if (!isMock) {
      try {
        const db = firebase.firestore();
        await db.collection("users").doc(uid).update({ active: user.active });
      } catch (err) {
        console.error("Firestore user status sync error:", err);
      }
    }
    
    renderAll();
  }
}

async function deleteUser(uid) {
  const users = MOCK_DB.getUsers();
  const userIdx = users.findIndex(u => u.uid === uid);
  if (userIdx !== -1) {
    const user = users[userIdx];
    if (confirm(`Are you sure you want to delete access profile for: ${user.email}?`)) {
      users.splice(userIdx, 1);
      MOCK_DB.saveUsers(users);
      
      // Remove password entry
      const passwords = MOCK_DB.getPasswords();
      delete passwords[user.email];
      localStorage.setItem('mock_db_passwords', JSON.stringify(passwords));
      
      createAuditLog(currentUser.email, null, `Deleted access profile for user: ${user.email}`);
      
      // If live firebase, delete Firestore doc
      const isMock = !firebaseConfig.apiKey || firebaseConfig.apiKey.includes("YOUR_FIREBASE_") || localStorage.getItem("psp_auth_mock") === "true";
      if (!isMock) {
        try {
          const db = firebase.firestore();
          await db.collection("users").doc(uid).delete();
        } catch (err) {
          console.error("Firestore user deletion sync error:", err);
        }
      }
      
      renderAll();
    }
  }
}

// Expose stage functions to global window scope so onclick bindings can reach them
window.progressGrindingJob = progressGrindingJob;
window.progressPolishingJob = progressPolishingJob;
window.progressFinalInspectionJob = progressFinalInspectionJob;
window.progressDispatchJob = progressDispatchJob;
window.toggleUserStatus = toggleUserStatus;
window.deleteUser = deleteUser;

// 13. DOM EVENTS HOOKS & ATTACHMENTS
function setupEventListeners() {
  // Modal Close triggers
  const modal = document.getElementById("modal-assign-operator");
  modal.querySelector(".modal-close").addEventListener("click", closeAssignModal);
  modal.querySelector(".modal-cancel-btn").addEventListener("click", closeAssignModal);

  // Operator modal submit form
  document.getElementById("operator-assign-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const kp = document.getElementById("modal-kp-display").textContent;
    if (!selectedOperatorName) {
      alert("Please select an operator first.");
      return;
    }
    startMaskingCycle(kp, selectedOperatorName, selectedShiftName);
  });

  // Action Panel buttons
  document.getElementById("btn-start-cycle").addEventListener("click", () => {
    if (selectedJobKp) openAssignModal(selectedJobKp);
  });
  document.getElementById("btn-pause-cycle").addEventListener("click", pauseMaskingCycle);
  document.getElementById("btn-resume-cycle").addEventListener("click", resumeMaskingCycle);
  document.getElementById("btn-end-cycle").addEventListener("click", endMaskingCycle);

  // Complete Masking modal triggers
  document.getElementById("btn-close-complete-masking").addEventListener("click", closeCompleteMaskingModal);
  document.getElementById("btn-cancel-complete-masking").addEventListener("click", closeCompleteMaskingModal);
  document.getElementById("masking-complete-form").addEventListener("submit", submitCompleteMasking);

  // Material forms
  document.getElementById("btn-add-mat-to-job").addEventListener("click", addMaterialToJob);

  // Hold management submits
  document.getElementById("btn-submit-hold").addEventListener("click", submitHoldJob);
  document.getElementById("btn-submit-resume").addEventListener("click", submitResumeJob);

  // Filters Queue listeners
  document.getElementById("filter-kp").addEventListener("input", renderLiveJobQueue);
  document.getElementById("filter-customer").addEventListener("input", renderLiveJobQueue);
  document.getElementById("filter-process").addEventListener("change", renderLiveJobQueue);
  document.getElementById("filter-status").addEventListener("change", renderLiveJobQueue);
  document.getElementById("btn-clear-filters").addEventListener("click", () => {
    document.getElementById("filter-kp").value = "";
    document.getElementById("filter-customer").value = "";
    document.getElementById("filter-process").value = "";
    document.getElementById("filter-status").value = "";
    renderLiveJobQueue();
  });

  // Filters History listeners
  document.getElementById("hist-filter-kp").addEventListener("input", renderJobHistory);
  document.getElementById("hist-filter-customer").addEventListener("input", renderJobHistory);
  document.getElementById("hist-filter-operator").addEventListener("input", renderJobHistory);
  document.getElementById("hist-filter-process").addEventListener("change", renderJobHistory);
  document.getElementById("btn-clear-hist-filters").addEventListener("click", () => {
    document.getElementById("hist-filter-kp").value = "";
    document.getElementById("hist-filter-customer").value = "";
    document.getElementById("hist-filter-operator").value = "";
    document.getElementById("hist-filter-process").value = "";
    renderJobHistory();
  });

  // Simulation Inspection Job Registry form
  document.getElementById("inspection-job-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const kpNo = document.getElementById("inspect-kp-no").value.trim();
    const partName = document.getElementById("inspect-part-name").value.trim();
    const cust = document.getElementById("inspect-customer").value.trim();
    const qty = parseInt(document.getElementById("inspect-quantity").value);
    const proc = document.getElementById("inspect-process-type").value;
    const prio = document.getElementById("inspect-priority").value;

    // Check duplicate
    const exists = jobs.some(j => j.kpNumber.toLowerCase() === kpNo.toLowerCase());
    if (exists) {
      alert("A job with this KP Number already exists in the system.");
      return;
    }

    const payload = {
      type: "CREATE_JOB",
      kpNo: kpNo,
      partName: partName,
      customer: cust,
      quantity: qty,
      processType: proc,
      priority: prio,
      inspectionDate: new Date().toISOString().split('T')[0]
    };

    // Optimistic UI mutation
    const newJob = {
      kpNumber: kpNo,
      partName: partName,
      customer: cust,
      quantity: qty,
      processType: proc,
      priority: prio,
      inspectionDate: new Date().toISOString().split('T')[0],
      receivedDate: new Date().toISOString().split('T')[0],
      currentDepartment: "Inspection",
      status: "Pending",
      masking: { status: "Pending", materials: [], holdHistory: [] },
      spraying: { status: "Pending" },
      grinding: { status: "Pending" },
      polishing: { status: "Pending" },
      finalInspection: { status: "Pending" },
      dispatch: { status: "Pending" }
    };
    jobs.push(newJob);

    // Reset Form & render instantly
    document.getElementById("inspection-job-form").reset();
    renderAll();

    // Background sync
    pendingSyncCount++;
    sendBackendPost(payload)
      .then(() => {
        pendingSyncCount--;
        if (pendingSyncCount === 0) {
          return loadState().then(() => renderAll());
        }
      })
      .catch(err => {
        pendingSyncCount--;
        console.error("Failed to sync job creation:", err);
        if (pendingSyncCount === 0) {
          // Rollback if failed
          jobs = jobs.filter(j => j.kpNumber !== kpNo);
          renderAll();
        }
      });
  });


  // System Controls
  document.getElementById("btn-reset-data").addEventListener("click", resetData);
  document.getElementById("btn-theme-toggle").addEventListener("click", toggleTheme);
  document.getElementById("btn-export-logs").addEventListener("click", () => {
    console.log("MES SHOP FLOOR AUDIT LOG:");
    console.table(auditLogs);
    alert("Audit log exported to Browser Developer Console (Ctrl+Shift+I or F12).");
  });

  // Logout event
  const logoutBtn = document.getElementById("btn-logout");
  if (logoutBtn) {
    logoutBtn.addEventListener("click", () => {
      createAuditLog(currentUser.email, null, "Logout Success");
      localStorage.removeItem("psp_logged_in_user");
      window.location.href = "login.html";
    });
  }

  // Access Denied Modal Close
  const closeAccessDeniedBtn = document.getElementById("btn-close-access-denied");
  if (closeAccessDeniedBtn) {
    closeAccessDeniedBtn.addEventListener("click", () => {
      document.getElementById("access-denied-modal").classList.remove("active");
    });
  }

  // User Management Role select filter
  const userRoleSelect = document.getElementById("user-role");
  if (userRoleSelect) {
    userRoleSelect.addEventListener("change", (e) => {
      const role = e.target.value;
      const deptSelect = document.getElementById("user-dept");
      if (deptSelect) {
        deptSelect.innerHTML = "";
        if (role === 'operator') {
          deptSelect.innerHTML = `
            <option value="Masking">Masking Operator</option>
            <option value="Spraying">Spraying Operator</option>
            <option value="Grinding">Grinding Operator</option>
            <option value="Polishing">Polishing Operator</option>
          `;
        } else {
          deptSelect.innerHTML = `
            <option value="All">All Departments (Admins / HR / Quality)</option>
            <option value="Production">Production</option>
            <option value="HR">HR</option>
            <option value="Quality">Quality</option>
          `;
        }
      }
    });
  }

  // User creation form submit
  const userForm = document.getElementById("user-creation-form");
  if (userForm) {
    userForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const email = document.getElementById("user-email").value.trim();
      const password = document.getElementById("user-password").value;
      const confirmPass = document.getElementById("user-confirm-password").value;
      const role = document.getElementById("user-role").value;
      const department = document.getElementById("user-dept").value;
      
      if (password !== confirmPass) {
        alert("Passwords do not match.");
        return;
      }
      if (password.length < 6) {
        alert("Password must be at least 6 characters.");
        return;
      }
      
      // === COMPANY EMAIL DOMAIN RESTRICTION ===
      var ALLOWED_DOMAIN = '@plasmaspray.co.in';
      if (!email.toLowerCase().endsWith(ALLOWED_DOMAIN)) {
        alert("Access Denied. Only @plasmaspray.co.in email addresses are allowed.");
        return;
      }
      
      const users = MOCK_DB.getUsers();
      
      // Singleton super admin check
      if (role === 'super_admin') {
        const hasSuper = users.some(u => u.role === 'super_admin');
        if (hasSuper) {
          alert("Super Admin account already exists.");
          return;
        }
      }
      
      if (users.some(u => u.email.toLowerCase() === email.toLowerCase())) {
        alert("A user with this email is already registered.");
        return;
      }
      
      const newUid = `uid-${Math.floor(100000 + Math.random() * 900000)}`;
      const newUser = {
        uid: newUid,
        email,
        role,
        department: role === 'super_admin' ? 'All' : department,
        active: true
      };
      
      MOCK_DB.addUser(newUser, password);
      
      const isMock = !firebaseConfig.apiKey || firebaseConfig.apiKey.includes("YOUR_FIREBASE_") || localStorage.getItem("psp_auth_mock") === "true";
      if (!isMock) {
        try {
          const db = firebase.firestore();
          await db.collection("users").doc(newUid).set({
            uid: newUid,
            email,
            role,
            department: newUser.department,
            active: true,
            createdAt: new Date().toISOString()
          });
        } catch (err) {
          console.error("Firestore user creation sync error:", err);
        }
      }
      
      createAuditLog(currentUser.email, null, `Created access profile for user: ${email} (${role.toUpperCase()})`);
      userForm.reset();
      renderAll();
      alert("User profile provisioned successfully.");
    });
  }
}

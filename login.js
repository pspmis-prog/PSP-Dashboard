/**
 * Secure Admin Gateway Client Controller for PSP MES Dashboard
 */

const state = {
  theme: 'dark',
  mode: 'login' // 'login' or 'signup'
};

// ==================== COMPANY EMAIL DOMAIN RESTRICTION ====================
const ALLOWED_DOMAIN = '@plasmaspray.co.in';
const ACCESS_DENIED_MSG = 'Access Denied. This system is restricted to authorized Plasma Spray employees using company email accounts (@plasmaspray.co.in).';

function isCompanyEmail(email) {
  if (!email || typeof email !== 'string') return false;
  return email.toLowerCase().trim().endsWith(ALLOWED_DOMAIN);
}

/**
 * Force logout: clears all session data, signs out of Firebase if available, and redirects to login.
 */
function forceUnauthorizedLogout(errorMessage) {
  // Clear local session
  localStorage.removeItem('psp_logged_in_user');
  // Sign out of Firebase if available
  try {
    if (typeof firebase !== 'undefined' && firebase.auth && firebase.auth()) {
      firebase.auth().signOut();
    }
  } catch (e) { /* ignore */ }
  // Show error and redirect
  if (errorMessage) {
    showErrorState(errorMessage);
  }
}

// Check if running in local mock mode
function isMockMode() {
  return !firebaseConfig.apiKey || firebaseConfig.apiKey.includes("YOUR_FIREBASE_") || localStorage.getItem("psp_auth_mock") === "true";
}

// ==================== MOCK DB USER INITIALIZATION ====================
const MOCK_DB = {
  init() {
    if (!localStorage.getItem('mock_db_users')) {
      const seedUsers = [
        { uid: "uid-super-admin", email: "admin@plasmaspray.co.in", role: "super_admin", department: "All", active: true },
        { uid: "uid-production-admin", email: "production@plasmaspray.co.in", role: "production_admin", department: "All", active: true },
        { uid: "uid-hr-admin", email: "hr@plasmaspray.co.in", role: "hr_admin", department: "All", active: true },
        { uid: "uid-quality-admin", email: "quality@plasmaspray.co.in", role: "quality_admin", department: "All", active: true },
        { uid: "uid-masking-operator", email: "masking@plasmaspray.co.in", role: "operator", department: "Masking", active: true },
        { uid: "uid-spraying-operator", email: "spraying@plasmaspray.co.in", role: "operator", department: "Spraying", active: true },
        { uid: "uid-grinding-operator", email: "grinding@plasmaspray.co.in", role: "operator", department: "Grinding", active: true },
        { uid: "uid-polishing-operator", email: "polishing@plasmaspray.co.in", role: "operator", department: "Polishing", active: true },
        { uid: "uid-suspended", email: "inactive@plasmaspray.co.in", role: "operator", department: "Masking", active: false }
      ];
      localStorage.setItem('mock_db_users', JSON.stringify(seedUsers));
      
      const seedPasswords = {
        "admin@plasmaspray.co.in": "admin123",
        "production@plasmaspray.co.in": "prod123",
        "hr@plasmaspray.co.in": "hr123",
        "quality@plasmaspray.co.in": "quality123",
        "masking@plasmaspray.co.in": "mask123",
        "spraying@plasmaspray.co.in": "spray123",
        "grinding@plasmaspray.co.in": "grind123",
        "polishing@plasmaspray.co.in": "polish123",
        "inactive@plasmaspray.co.in": "inactive123"
      };
      localStorage.setItem('mock_db_passwords', JSON.stringify(seedPasswords));
    }
  },
  getUsers() {
    return JSON.parse(localStorage.getItem('mock_db_users') || '[]');
  },
  getPasswords() {
    return JSON.parse(localStorage.getItem('mock_db_passwords') || '{}');
  },
  addUser(user, password) {
    const users = this.getUsers();
    users.push(user);
    localStorage.setItem('mock_db_users', JSON.stringify(users));

    const passwords = this.getPasswords();
    passwords[user.email] = password;
    localStorage.setItem('mock_db_passwords', JSON.stringify(passwords));
  }
};

// ==================== FIREBASE SDK DYNAMIC LOADER ====================
function loadFirebaseSDKs(callback) {
  if (isMockMode()) {
    callback();
    return;
  }
  
  const sApp = document.createElement("script");
  sApp.src = "https://www.gstatic.com/firebasejs/10.8.0/firebase-app-compat.js";
  sApp.onload = () => {
    const sAuth = document.createElement("script");
    sAuth.src = "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth-compat.js";
    sAuth.onload = () => {
      const sStore = document.createElement("script");
      sStore.src = "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore-compat.js";
      sStore.onload = callback;
      document.head.appendChild(sStore);
    };
    document.head.appendChild(sAuth);
  };
  sApp.onerror = () => {
    console.warn("Firebase CDN failed to load. Falling back to local Mock Mode.");
    localStorage.setItem("psp_auth_mock", "true");
    callback();
  };
  document.head.appendChild(sApp);
}

// ==================== AUTH ACTIONS ====================

// Local audit log helper for logins
function logLocalAuthAction(userEmail, action, role, dept) {
  try {
    const localLogs = localStorage.getItem("mes_audit_logs");
    let auditLogs = localLogs ? JSON.parse(localLogs) : [];
    const newLog = {
      timestamp: new Date().toISOString(),
      user: userEmail,
      role: role || "N/A",
      department: dept || "System",
      kpNumber: "N/A",
      action: action
    };
    auditLogs.unshift(newLog);
    localStorage.setItem("mes_audit_logs", JSON.stringify(auditLogs));
  } catch (e) {
    console.error("Failed to write local auth audit log:", e);
  }
}

async function handleAuthAction(email, password, confirmPassword, role, department) {
  showLoginAlert(""); // Clear alert
  
  const loginForm = document.getElementById("login-form");
  const loadingOverlay = document.getElementById("loading-overlay");
  const btnSubmit = document.getElementById("btn-submit-login");
  const statusText = document.getElementById("loading-status-text");

  // ===== COMPANY EMAIL DOMAIN VALIDATION (applies to BOTH login and signup) =====
  if (!isCompanyEmail(email)) {
    showErrorState(ACCESS_DENIED_MSG);
    return;
  }

  // Validate Operator Department Mapping
  if (state.mode === 'signup') {
    if (password !== confirmPassword) {
      showErrorState("Passwords do not match. Please verify.");
      return;
    }
    if (password.length < 6) {
      showErrorState("Password must be at least 6 characters long.");
      return;
    }
    if (role === 'operator' && ['Masking', 'Spraying', 'Grinding', 'Polishing'].indexOf(department) === -1) {
      showErrorState("Operator role must be assigned to Masking, Spraying, Grinding, or Polishing department.");
      return;
    }
    if (role !== 'operator' && role !== 'super_admin' && department !== 'All') {
      showErrorState("Admin roles (Production, HR, Quality) should be assigned to 'All Departments' access.");
      return;
    }
  }

  loginForm.classList.add("hidden");
  loadingOverlay.classList.remove("hidden");
  btnSubmit.disabled = true;

  if (isMockMode()) {
    // ==================== MOCK AUTH ====================
    if (state.mode === 'login') {
      statusText.textContent = "Verifying credentials...";
      setTimeout(() => {
        const users = MOCK_DB.getUsers();
        const passwords = MOCK_DB.getPasswords();
        const user = users.find(u => u.email.toLowerCase() === email.toLowerCase());
        
        if (!user || passwords[email] !== password) {
          showErrorState("Invalid credentials. Try admin@plasmaspray.co.in / admin123");
          return;
        }
        if (!user.active) {
          showErrorState("Access Denied. Account is suspended/deactivated.");
          return;
        }

        statusText.textContent = "Authenticating profile...";
        setTimeout(() => {
          // Set session
          const sessionUser = {
            uid: user.uid,
            email: user.email,
            role: user.role,
            department: user.department,
            name: user.email.split('@')[0],
            active: true
          };
          localStorage.setItem("psp_logged_in_user", JSON.stringify(sessionUser));
          logLocalAuthAction(user.email, "Login Success (Mock)", user.role, user.department);
          
          showSuccessState("index.html", "Authentication Approved");
        }, 1000);
      }, 1200);

    } else {
      // Mock Sign Up with Super Admin Singleton check
      statusText.textContent = "Validating registration rules...";
      setTimeout(() => {
        const users = MOCK_DB.getUsers();
        
        // Super Admin Singleton Check
        if (role === 'super_admin') {
          const hasSuperAdmin = users.some(u => u.role === 'super_admin');
          if (hasSuperAdmin) {
            showErrorState("Super Admin account already exists.");
            return;
          }
        }

        if (users.some(u => u.email.toLowerCase() === email.toLowerCase())) {
          showErrorState("User email is already registered.");
          return;
        }

        const newUid = `uid-${Math.floor(100000 + Math.random() * 900000)}`;
        const newUser = {
          uid: newUid,
          email: email,
          role: role,
          department: role === 'super_admin' ? 'All' : department,
          active: true
        };

        MOCK_DB.addUser(newUser, password);
        statusText.textContent = "Initializing profile...";
        
        setTimeout(() => {
          const sessionUser = {
            uid: newUid,
            email: email,
            role: role,
            department: newUser.department,
            name: email.split('@')[0],
            active: true
          };
          localStorage.setItem("psp_logged_in_user", JSON.stringify(sessionUser));
          logLocalAuthAction(email, "Account Created & Logged In (Mock)", role, newUser.department);
          
          showSuccessState("index.html", role === 'super_admin' ? "Super Admin Account Created" : "Account Created Successfully");
        }, 1000);
      }, 1200);
    }

  } else {
    // ==================== LIVE FIREBASE AUTH ====================
    try {
      const db = firebase.firestore();
      
      if (state.mode === 'login') {
        statusText.textContent = "Connecting to Authentication server...";
        const userCredential = await firebase.auth().signInWithEmailAndPassword(email, password);
        const user = userCredential.user;

        // ===== DOMAIN CHECK after Firebase auth =====
        if (!isCompanyEmail(user.email)) {
          await firebase.auth().signOut();
          localStorage.removeItem('psp_logged_in_user');
          showErrorState(ACCESS_DENIED_MSG);
          return;
        }
        
        statusText.textContent = "Acquiring access levels...";
        
        let userProfile = null;
        let firestoreAvailable = true;
        
        try {
          const doc = await db.collection("users").doc(user.uid).get();
          
          if (!doc.exists) {
            // Auto-create profile for verified company email users
            statusText.textContent = "Creating user profile...";
            const defaultProfile = {
              uid: user.uid,
              email: user.email,
              role: "operator",
              department: "All",
              active: true,
              createdAt: firebase.firestore.FieldValue.serverTimestamp()
            };
            try {
              await db.collection("users").doc(user.uid).set(defaultProfile);
              userProfile = defaultProfile;
            } catch (writeErr) {
              console.warn("Could not write user profile to Firestore:", writeErr);
              userProfile = defaultProfile;
            }
          } else {
            userProfile = doc.data();
          }
        } catch (firestoreErr) {
          console.warn("Firestore access error, falling back to Auth-only session:", firestoreErr);
          firestoreAvailable = false;
          // Fallback: create session from Firebase Auth data only
          userProfile = {
            role: "operator",
            department: "All",
            active: true
          };
        }

        if (userProfile.active !== true) {
          await firebase.auth().signOut();
          showErrorState("Access Denied. Your account has been suspended by an administrator.");
          return;
        }

        statusText.textContent = "Establishing security session...";
        const sessionUser = {
          uid: user.uid,
          email: user.email,
          role: userProfile.role,
          department: userProfile.department,
          name: user.displayName || user.email.split('@')[0],
          active: true
        };
        localStorage.setItem("psp_logged_in_user", JSON.stringify(sessionUser));
        logLocalAuthAction(user.email, "Login Success", userProfile.role, userProfile.department);
        
        if (!firestoreAvailable) {
          console.warn("Note: Logged in with limited Firestore access. User role defaults to 'operator'. Update Firestore rules to enable full role management.");
        }
        
        showSuccessState("index.html", "Authentication Approved");

      } else {
        // Sign Up with live Super Admin check
        statusText.textContent = "Verifying platform parameters...";
        
        if (role === 'super_admin') {
          try {
            const superQuery = await db.collection("users").where("role", "==", "super_admin").limit(1).get();
            if (!superQuery.empty) {
              showErrorState("Super Admin account already exists.");
              return;
            }
          } catch (queryErr) {
            console.warn("Could not verify Super Admin singleton (Firestore permission issue). Proceeding with signup:", queryErr);
          }
        }

        statusText.textContent = "Registering user profile...";
        const userCredential = await firebase.auth().createUserWithEmailAndPassword(email, password);
        const user = userCredential.user;

        // ===== DOMAIN CHECK after Firebase signup =====
        if (!isCompanyEmail(user.email)) {
          try { await firebase.auth().currentUser.delete(); } catch(e) {}
          await firebase.auth().signOut();
          localStorage.removeItem('psp_logged_in_user');
          showErrorState(ACCESS_DENIED_MSG);
          return;
        }

        statusText.textContent = "Configuring role database...";
        const userProfile = {
          uid: user.uid,
          email: email,
          role: role,
          department: role === 'super_admin' ? 'All' : department,
          active: true,
          createdAt: firebase.firestore.FieldValue.serverTimestamp()
        };

        try {
          await db.collection("users").doc(user.uid).set(userProfile);
        } catch (writeErr) {
          console.warn("Could not write user profile to Firestore (permission issue). Session will be created locally:", writeErr);
        }

        statusText.textContent = "Linking session credentials...";
        const sessionUser = {
          uid: user.uid,
          email: email,
          role: role,
          department: userProfile.department,
          name: email.split('@')[0],
          active: true
        };
        localStorage.setItem("psp_logged_in_user", JSON.stringify(sessionUser));
        logLocalAuthAction(email, "Account Provisioned & Authenticated", role, userProfile.department);
        
        showSuccessState("index.html", role === 'super_admin' ? "Super Admin Configured" : "Account Provisioned");
      }

    } catch (error) {
      console.error("Authentication error:", error);
      showErrorState(error.message);
    }
  }
}

// Handles Google/Apple social sign-in mock routing
async function handleSocialLogin(providerName) {
  showLoginAlert("");
  
  const loginForm = document.getElementById("login-form");
  const loadingOverlay = document.getElementById("loading-overlay");
  const statusText = document.getElementById("loading-status-text");

  const role = document.getElementById("login-role").value || "operator";
  const department = document.getElementById("login-dept").value || "Masking";

  if (isMockMode()) {
    const mockEmail = prompt(`Enter mock corporate email to simulate ${providerName === 'google' ? 'Google' : 'Apple'} Sign-In:`, 
                             `${providerName}-staff@plasmaspray.co.in`);
    
    if (!mockEmail || mockEmail.trim() === "") return;

    // ===== DOMAIN CHECK for social login mock =====
    if (!isCompanyEmail(mockEmail.trim())) {
      showErrorState(ACCESS_DENIED_MSG);
      return;
    }

    loginForm.classList.add("hidden");
    loadingOverlay.classList.remove("hidden");
    statusText.textContent = `Establishing connection to ${providerName} credential provider...`;

    setTimeout(() => {
      const users = MOCK_DB.getUsers();
      let user = users.find(u => u.email.toLowerCase() === mockEmail.toLowerCase().trim());

      if (!user) {
        // Check Super Admin constraint if signup role is super_admin
        if (role === 'super_admin') {
          const hasSuperAdmin = users.some(u => u.role === 'super_admin');
          if (hasSuperAdmin) {
            showErrorState("Super Admin account already exists.");
            return;
          }
        }

        const newUid = `uid-oauth-${Math.floor(100000 + Math.random() * 900000)}`;
        user = {
          uid: newUid,
          email: mockEmail.trim().toLowerCase(),
          role: role,
          department: role === 'super_admin' ? 'All' : department,
          active: true
        };
        MOCK_DB.addUser(user, "oauth_mock_password");
        statusText.textContent = "Creating profile and linking OAuth credentials...";
      } else {
        statusText.textContent = "Verifying profile permissions...";
      }

      if (!user.active) {
        showErrorState("Access Denied. Account is suspended.");
        return;
      }

      setTimeout(() => {
        const sessionUser = {
          uid: user.uid,
          email: user.email,
          role: user.role,
          department: user.department,
          name: user.email.split('@')[0],
          active: true
        };
        localStorage.setItem("psp_logged_in_user", JSON.stringify(sessionUser));
        logLocalAuthAction(user.email, `Social Login Success via ${providerName}`, user.role, user.department);
        
        showSuccessState("index.html", "OAuth Handshake Success");
      }, 1000);
    }, 1200);

  } else {
    // Production Firebase Social Login
    try {
      let provider;
      if (providerName === 'google') {
        provider = new firebase.auth.GoogleAuthProvider();
      } else if (providerName === 'apple') {
        provider = new firebase.auth.OAuthProvider('apple.com');
      } else {
        throw new Error("Provider not supported.");
      }

      loginForm.classList.add("hidden");
      loadingOverlay.classList.remove("hidden");
      statusText.textContent = `Launching secure browser popups for ${providerName}...`;

      const userCredential = await firebase.auth().signInWithPopup(provider);
      const user = userCredential.user;

      // ===== DOMAIN CHECK after social Firebase auth =====
      if (!isCompanyEmail(user.email)) {
        await firebase.auth().signOut();
        localStorage.removeItem('psp_logged_in_user');
        showErrorState(ACCESS_DENIED_MSG);
        return;
      }

      statusText.textContent = "Connecting user records...";
      const db = firebase.firestore();
      const docRef = db.collection("users").doc(user.uid);
      const doc = await docRef.get();

      if (!doc.exists) {
        // Validate Super Admin singleton before setting up new social user
        if (role === 'super_admin') {
          const superQuery = await db.collection("users").where("role", "==", "super_admin").limit(1).get();
          if (!superQuery.empty) {
            await firebase.auth().signOut();
            showErrorState("Super Admin account already exists.");
            return;
          }
        }

        statusText.textContent = "Creating authorization profile...";
        const userProfile = {
          uid: user.uid,
          email: user.email,
          role: role,
          department: role === 'super_admin' ? 'All' : department,
          active: true,
          createdAt: firebase.firestore.FieldValue.serverTimestamp()
        };
        await docRef.set(userProfile);
      } else {
        const existingProfile = doc.data();
        if (existingProfile.active !== true) {
          await firebase.auth().signOut();
          showErrorState("Access Denied. Account has been deactivated.");
          return;
        }
      }

      const activeProfile = doc.exists ? doc.data() : { role, department: role === 'super_admin' ? 'All' : department };
      const sessionUser = {
        uid: user.uid,
        email: user.email,
        role: activeProfile.role,
        department: activeProfile.department,
        name: user.displayName || user.email.split('@')[0],
        active: true
      };
      localStorage.setItem("psp_logged_in_user", JSON.stringify(sessionUser));
      logLocalAuthAction(user.email, `Social Login Success via ${providerName}`, activeProfile.role, activeProfile.department);
      
      showSuccessState("index.html", "OAuth Connection Complete");

    } catch (error) {
      console.error(`${providerName} login transaction error:`, error);
      showErrorState(error.message);
    }
  }
}

// Show error messages with shake animation
function showErrorState(errorMsg) {
  document.getElementById("loading-overlay").classList.add("hidden");
  document.getElementById("login-form").classList.remove("hidden");
  document.getElementById("btn-submit-login").disabled = false;
  showLoginAlert(errorMsg, "danger");

  const card = document.getElementById("login-card");
  card.classList.remove("shake");
  void card.offsetWidth; // Trigger reflow to restart animation
  card.classList.add("shake");
  setTimeout(() => card.classList.remove("shake"), 400);
}

// Show success and trigger redirect
function showSuccessState(redirectUrl, titleText) {
  document.getElementById("loading-overlay").classList.add("hidden");
  
  const successScreen = document.getElementById("success-screen");
  document.getElementById("success-title").textContent = titleText;
  successScreen.classList.remove("hidden");
  
  const manualBtn = document.getElementById("manual-redirect-btn");
  manualBtn.href = redirectUrl;
  
  setTimeout(() => {
    window.location.href = redirectUrl;
  }, 1200);
}

// Theme manager
function initTheme() {
  const savedTheme = localStorage.getItem("mes_theme") || 'light';
  setTheme(savedTheme);
  
  const themeToggleBtn = document.getElementById("theme-toggle-btn");
  if (themeToggleBtn) {
    themeToggleBtn.addEventListener("click", () => {
      const nextTheme = document.body.classList.contains("dark-theme") ? 'light' : 'dark';
      setTheme(nextTheme);
    });
  }
}

function setTheme(theme) {
  const themeIcon = document.getElementById("theme-icon");
  if (theme === 'dark') {
    document.body.classList.add("dark-theme");
    localStorage.setItem("mes_theme", "dark");
    if (themeIcon) themeIcon.textContent = "☀️";
  } else {
    document.body.classList.remove("dark-theme");
    localStorage.setItem("mes_theme", "light");
    if (themeIcon) themeIcon.textContent = "🌙";
  }
}

// Info Slider
function initSlideshow() {
  const slides = document.querySelectorAll(".slide");
  const captions = document.querySelectorAll(".slide-caption");
  const indicators = document.querySelectorAll(".indicator");
  if (slides.length <= 1) return;
  
  let currentIndex = 0;
  
  setInterval(() => {
    // Remove active from current
    slides[currentIndex].classList.remove("active");
    if (captions[currentIndex]) captions[currentIndex].classList.remove("active");
    if (indicators[currentIndex]) indicators[currentIndex].classList.remove("active");
    
    // Advance index
    currentIndex = (currentIndex + 1) % slides.length;
    
    // Add active to next
    slides[currentIndex].classList.add("active");
    if (captions[currentIndex]) captions[currentIndex].classList.add("active");
    if (indicators[currentIndex]) indicators[currentIndex].classList.add("active");
  }, 5000);
}

// Toast System
function showToast(title, message, type = 'danger') {
  const container = document.getElementById("toast-container");
  if (!container) return;

  const toast = document.createElement("div");
  toast.className = `toast ${type}`;
  
  let iconSvg = "";
  if (type === 'danger') {
    iconSvg = `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width: 18px; height: 18px; color: #ef4444; flex-shrink: 0;"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>`;
  } else {
    iconSvg = `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width: 18px; height: 18px; color: #10b981; flex-shrink: 0;"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg>`;
  }

  toast.innerHTML = `
    ${iconSvg}
    <div class="toast-content">
      <div class="toast-title">${title}</div>
      <div class="toast-desc">${message}</div>
    </div>
    <button type="button" class="toast-close">&times;</button>
  `;

  container.appendChild(toast);

  setTimeout(() => toast.classList.add("show"), 10);

  const timer = setTimeout(() => dismissToast(toast), 4000);

  toast.querySelector(".toast-close").addEventListener("click", () => {
    clearTimeout(timer);
    dismissToast(toast);
  });
}

function dismissToast(toast) {
  toast.classList.remove("show");
  setTimeout(() => toast.remove(), 300);
}

function showLoginAlert(msg, level = "danger") {
  if (!msg) return;
  const title = level === 'danger' ? 'Access Denied' : 'Notice';
  showToast(title, msg, level);
}

// ==================== INITIALIZER ====================
document.addEventListener("DOMContentLoaded", () => {
  MOCK_DB.init();
  initTheme();
  initSlideshow();

  const tabLogin = document.getElementById("tab-login");
  const tabSignup = document.getElementById("tab-signup");
  const confirmPasswordGroup = document.getElementById("confirm-password-group");
  const signupRoleGroup = document.getElementById("signup-role-group");
  const signupDeptGroup = document.getElementById("signup-dept-group");
  const btnSubmit = document.getElementById("btn-submit-login");

  tabLogin.addEventListener("click", () => {
    state.mode = 'login';
    tabLogin.classList.add("active");
    tabSignup.classList.remove("active");
    confirmPasswordGroup.classList.add("hidden");
    signupRoleGroup.classList.add("hidden");
    signupDeptGroup.classList.add("hidden");
    
    document.getElementById("login-confirm-password").required = false;
    document.getElementById("login-role").required = false;
    document.getElementById("login-dept").required = false;
    
    btnSubmit.innerHTML = '<span class="btn-text">Sign In</span><span class="btn-arrow">→</span>';
    const formTitle = document.getElementById("form-title");
    if (formTitle) formTitle.textContent = "Sign in to your account";
  });

  tabSignup.addEventListener("click", () => {
    state.mode = 'signup';
    tabSignup.classList.add("active");
    tabLogin.classList.remove("active");
    confirmPasswordGroup.classList.remove("hidden");
    signupRoleGroup.classList.remove("hidden");
    signupDeptGroup.classList.remove("hidden");
    
    document.getElementById("login-confirm-password").required = true;
    document.getElementById("login-role").required = true;
    document.getElementById("login-dept").required = true;
    
    btnSubmit.innerHTML = '<span class="btn-text">Create Account</span><span class="btn-arrow">→</span>';
    const formTitle = document.getElementById("form-title");
    if (formTitle) formTitle.textContent = "Create your account";
  });
  
  // Filter department choices based on selected signup role
  const roleSelect = document.getElementById("login-role");
  const deptSelect = document.getElementById("login-dept");
  roleSelect.addEventListener("change", (e) => {
    const selectedRole = e.target.value;
    deptSelect.innerHTML = "";
    
    if (selectedRole === 'operator') {
      deptSelect.innerHTML = `
        <option value="Masking">Masking Operator</option>
        <option value="Spraying">Spraying Operator</option>
        <option value="Grinding">Grinding Operator</option>
        <option value="Polishing">Polishing Operator</option>
      `;
    } else {
      deptSelect.innerHTML = `
        <option value="All">All Departments (Admin / Manager / HR / Quality)</option>
        <option value="Production">Production</option>
        <option value="HR">HR</option>
        <option value="Quality">Quality</option>
      `;
    }
  });

  document.getElementById("login-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const email = document.getElementById("login-email").value.trim();
    const pass = document.getElementById("login-password").value;
    const confirmPass = document.getElementById("login-confirm-password").value;
    const role = document.getElementById("login-role").value;
    const department = document.getElementById("login-dept").value;
    
    handleAuthAction(email, pass, confirmPass, role, department);
  });

  document.getElementById("btn-google-login").addEventListener("click", () => {
    handleSocialLogin('google');
  });

  document.getElementById("btn-apple-login").addEventListener("click", () => {
    handleSocialLogin('apple');
  });

  loadFirebaseSDKs(() => {
    if (!isMockMode()) {
      firebase.initializeApp(firebaseConfig);
      console.log("Firebase Auth initialized in secure production mode.");
    } else {
      console.log("Running in secure local mock gate mode.");
    }
  });
});

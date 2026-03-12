/**
 * Injectable Claude automator — runs inside the Claude WebContentsView.
 * Self-contained IIFE. Reads plan from window.__dumpgptPlan.
 * Communicates via window globals:
 *   window.__dumpgptAutomateProgress — { step, status, progress, detail }
 *   window.__dumpgptAutomateResult   — true (set on completion)
 *   window.__dumpgptAutomateError    — string (set on failure)
 */
(async function dumpgptAutomator() {
  'use strict';

  // ─── CSS Selectors ──────────────────────────────────────────────────
  const SELECTORS = {
    projectsPage: {
      createButton: 'button[data-testid="create-project-button"], a[href*="/new"], button:has(> span:text("Create"))',
    },
    projectForm: {
      nameInput: 'input[name="name"], input[placeholder*="roject"], input[aria-label*="name"]',
      descriptionInput: 'textarea[name="description"], textarea[placeholder*="escription"]',
      submitButton: 'button[type="submit"], button:has(> span:text("Create"))',
    },
    projectSettings: {
      instructionsTextarea: 'textarea[data-testid="project-instructions"], textarea[placeholder*="nstruction"]',
      saveButton: 'button:has(> span:text("Save")), button[type="submit"]',
    },
    fileUpload: {
      fileInput: 'input[type="file"][accept], input[type="file"]',
    },
    memoryImport: {
      importTextarea: 'textarea[data-testid="memory-import"], textarea[placeholder*="memory"], textarea',
      importButton: 'button:has(> span:text("Add to memory")), button:has(> span:text("Import")), button[type="submit"]',
    },
  };

  // ─── Helpers ────────────────────────────────────────────────────────

  function humanDelay() {
    const delay = 500 + Math.random() * 1000;
    return new Promise(resolve => setTimeout(resolve, delay));
  }

  async function waitForElement(selectors, timeout = 10000) {
    const selectorList = selectors.split(',').map(s => s.trim());

    for (const sel of selectorList) {
      try {
        const el = document.querySelector(sel);
        if (el) return el;
      } catch { /* skip */ }
    }

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        observer.disconnect();
        resolve(null);
      }, timeout);

      const observer = new MutationObserver(() => {
        for (const sel of selectorList) {
          try {
            const el = document.querySelector(sel);
            if (el) {
              clearTimeout(timer);
              observer.disconnect();
              resolve(el);
              return;
            }
          } catch { /* skip */ }
        }
      });

      observer.observe(document.body, { childList: true, subtree: true });
    });
  }

  function setInputValue(element, value) {
    const proto = element instanceof HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
    const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;

    if (nativeSetter) {
      nativeSetter.call(element, value);
    } else {
      element.value = value;
    }

    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function setProgress(step, status, progress, detail) {
    window.__dumpgptAutomateProgress = { step, status, progress, detail };
  }

  // ─── Automation Functions ───────────────────────────────────────────

  async function createProject(name, description, instructions) {
    // Navigate to projects page
    window.location.href = 'https://claude.ai/projects';
    await humanDelay();
    await humanDelay();

    // Click create button
    const createBtn = await waitForElement(SELECTORS.projectsPage.createButton);
    if (!createBtn) {
      throw new Error('Could not find "Create Project" button');
    }
    createBtn.click();
    await humanDelay();

    // Fill name
    const nameInput = await waitForElement(SELECTORS.projectForm.nameInput);
    if (!nameInput) throw new Error('Could not find project name input');
    setInputValue(nameInput, name);
    await humanDelay();

    // Fill description
    const descInput = await waitForElement(SELECTORS.projectForm.descriptionInput);
    if (descInput) {
      setInputValue(descInput, description);
      await humanDelay();
    }

    // Submit
    const submitBtn = await waitForElement(SELECTORS.projectForm.submitButton);
    if (!submitBtn) throw new Error('Could not find submit button');
    submitBtn.click();
    await humanDelay();
    await humanDelay();

    const projectUrl = window.location.href;

    // Set custom instructions if provided
    if (instructions) {
      const instructionsArea = await waitForElement(SELECTORS.projectSettings.instructionsTextarea);
      if (instructionsArea) {
        setInputValue(instructionsArea, instructions);
        await humanDelay();
        const saveBtn = await waitForElement(SELECTORS.projectSettings.saveButton);
        if (saveBtn) {
          saveBtn.click();
          await humanDelay();
        }
      }
    }

    return projectUrl;
  }

  async function uploadFile(fileName, content) {
    const fileInput = await waitForElement(SELECTORS.fileUpload.fileInput);
    if (!fileInput) {
      throw new Error('Could not find file upload input');
    }

    const blob = new Blob([content], { type: 'text/markdown' });
    const file = new File([blob], fileName, { type: 'text/markdown' });
    const dt = new DataTransfer();
    dt.items.add(file);
    fileInput.files = dt.files;
    fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    await humanDelay();
    await new Promise(resolve => setTimeout(resolve, 2000));
  }

  async function importMemory(text) {
    window.location.href = 'https://claude.ai/settings/capabilities?open_memory_import=true';
    await humanDelay();
    await humanDelay();

    const textarea = await waitForElement(SELECTORS.memoryImport.importTextarea);
    if (!textarea) {
      throw new Error('Could not find memory import textarea');
    }

    setInputValue(textarea, text);
    await humanDelay();

    const importBtn = await waitForElement(SELECTORS.memoryImport.importButton);
    if (importBtn) {
      importBtn.click();
      await humanDelay();
    }
  }

  // ─── Main execution ─────────────────────────────────────────────────

  try {
    const plan = JSON.parse(window.__dumpgptPlan);

    // Create projects and upload files
    for (const project of plan.projects) {
      try {
        setProgress(`project-${project.id}`, 'in-progress', 0.05, `Creating project: ${project.name}`);
        const url = await createProject(
          project.name,
          project.description,
          project.customInstructions,
        );

        for (let index = 0; index < project.files.length; index++) {
          const file = project.files[index];
          const content = typeof file.content === 'string' ? file.content : '';
          const fileProgress = project.files.length > 0
            ? 0.2 + ((index + 1) / project.files.length) * 0.7
            : 0.9;
          setProgress(
            `project-${project.id}`,
            'in-progress',
            Math.min(fileProgress, 0.95),
            `Uploading ${index + 1} of ${project.files.length}: ${file.name}`,
          );
          await uploadFile(file.name, content);
        }

        setProgress(`project-${project.id}`, 'completed', 1, `Created: ${project.name}`);
      } catch (err) {
        setProgress(`project-${project.id}`, 'failed', 1, `Failed: ${err.message}`);
      }
    }

    // Import memory
    if (plan.memoryImport && plan.memoryImport.sourceItems.length > 0) {
      try {
        setProgress('memory-import', 'in-progress', 0.1, 'Importing memory');
        await importMemory(plan.memoryImport.memoryText);
        setProgress('memory-import', 'completed', 1, 'Memory imported');
      } catch (err) {
        setProgress('memory-import', 'failed', 1, `Failed: ${err.message}`);
      }
    }

    window.__dumpgptAutomateResult = true;
  } catch (err) {
    window.__dumpgptAutomateError = err.message || 'Automation failed';
  }
})();

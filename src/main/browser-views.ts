import { BrowserWindow, WebContentsView, type WebContents } from 'electron';
import { getChatGPTSession, getClaudeSession } from './sessions';
import { IPC } from '../shared/ipc-channels';

const PANEL_WIDTH = 380;

function removeWebdriverFlag(webContents: WebContents) {
  webContents.on('dom-ready', () => {
    webContents.executeJavaScript(
      `Object.defineProperty(navigator, 'webdriver', { get: () => undefined });`
    ).catch(() => {});
  });
}

export class BrowserViews {
  private chatgptView: WebContentsView;
  private claudeView: WebContentsView;
  private parentWindow: BrowserWindow;

  constructor(parentWindow: BrowserWindow) {
    this.parentWindow = parentWindow;

    this.chatgptView = new WebContentsView({
      webPreferences: {
        session: getChatGPTSession(),
        contextIsolation: true,
        sandbox: false, // popup-based auth providers need Electron APIs
      },
    });

    this.claudeView = new WebContentsView({
      webPreferences: {
        session: getClaudeSession(),
        contextIsolation: true,
        sandbox: false,
      },
    });

    // Handle OAuth popups (Google sign-in opens in window.open)
    this.setupOAuthPopupHandler(this.chatgptView, 'chatgpt');
    this.setupOAuthPopupHandler(this.claudeView, 'claude');

    // Remove navigator.webdriver flag that Google uses to detect automation
    removeWebdriverFlag(this.chatgptView.webContents);
    removeWebdriverFlag(this.claudeView.webContents);

    // Load initial URLs
    this.chatgptView.webContents.loadURL('https://chatgpt.com');
    this.claudeView.webContents.loadURL('https://claude.ai');
  }

  /**
   * Google auth is blocked outright in embedded browsers, while other providers
   * still use window.open() popups that must be handled manually.
   */
  private setupOAuthPopupHandler(view: WebContentsView, service: 'chatgpt' | 'claude') {
    const handleGoogleAuth = (url: string) => {
      if (!this.isBlockedGoogleAuth(url)) {
        return false;
      }

      this.parentWindow.webContents.send(IPC.AUTH_NOTICE, {
        service,
        provider: 'google',
        title: 'Google sign-in is blocked here',
        message: `Google blocks OAuth inside embedded browsers like DumpGPT. Use ${service === 'chatgpt' ? 'ChatGPT' : 'Claude'} email login or another provider inside the app instead.`,
      });
      return true;
    };

    view.webContents.on('will-navigate', (event, url) => {
      if (handleGoogleAuth(url)) {
        event.preventDefault();
      }
    });

    view.webContents.on('will-redirect', (event, url) => {
      if (handleGoogleAuth(url)) {
        event.preventDefault();
      }
    });

    view.webContents.setWindowOpenHandler(({ url }) => {
      if (handleGoogleAuth(url)) {
        return { action: 'deny' };
      }

      // Allow Apple, Microsoft, and Auth0 popups
      if (
        url.includes('appleid.apple.com') ||
        url.includes('login.microsoftonline.com') ||
        url.includes('login.live.com') ||
        url.includes('auth0.com')
      ) {
        // Open in a popup BrowserWindow that shares the same session
        const popup = new BrowserWindow({
          width: 500,
          height: 700,
          parent: this.parentWindow,
          modal: false,
          webPreferences: {
            session: view.webContents.session,
            contextIsolation: true,
            sandbox: false,
          },
        });
        popup.loadURL(url);
        removeWebdriverFlag(popup.webContents);

        // Close popup when auth completes (redirects back to origin site)
        popup.webContents.on('will-redirect', (_event, redirectUrl) => {
          if (redirectUrl.includes('chatgpt.com') || redirectUrl.includes('claude.ai')) {
            // Auth completed, load the redirect in the original view and close popup
            view.webContents.loadURL(redirectUrl);
            popup.close();
          }
        });

        // Also handle navigation (some auth flows navigate instead of redirect)
        popup.webContents.on('will-navigate', (_event, navUrl) => {
          if (
            (navUrl.includes('chatgpt.com') || navUrl.includes('claude.ai')) &&
            !navUrl.includes('accounts.google.com')
          ) {
            view.webContents.loadURL(navUrl);
            popup.close();
          }
        });

        return { action: 'deny' }; // We handled it manually
      }

      // For other URLs, open in the same view
      return { action: 'allow' };
    });
  }

  private isBlockedGoogleAuth(url: string) {
    return url.includes('accounts.google.com') || url.includes('myaccount.google.com');
  }

  get chatgptWebContents() {
    return this.chatgptView.webContents;
  }

  get claudeWebContents() {
    return this.claudeView.webContents;
  }

  showChatGPT() {
    this.hideBoth();
    this.parentWindow.contentView.addChildView(this.chatgptView);
    this.layoutBrowserView(this.chatgptView);
  }

  showClaude() {
    this.hideBoth();
    this.parentWindow.contentView.addChildView(this.claudeView);
    this.layoutBrowserView(this.claudeView);
  }

  hideBoth() {
    const children = this.parentWindow.contentView.children;
    if (children.includes(this.chatgptView)) {
      this.parentWindow.contentView.removeChildView(this.chatgptView);
    }
    if (children.includes(this.claudeView)) {
      this.parentWindow.contentView.removeChildView(this.claudeView);
    }
  }

  private layoutBrowserView(view: WebContentsView) {
    const [width, height] = this.parentWindow.getContentSize();
    view.setBounds({
      x: PANEL_WIDTH,
      y: 0,
      width: width - PANEL_WIDTH,
      height,
    });
  }

  /** Call on window resize to update browser view bounds */
  relayout() {
    for (const view of [this.chatgptView, this.claudeView]) {
      if (this.parentWindow.contentView.children.includes(view)) {
        this.layoutBrowserView(view);
      }
    }
  }

  destroy() {
    this.hideBoth();
  }
}

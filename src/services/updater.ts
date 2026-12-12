import { Platform, Linking } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import * as IntentLauncher from 'expo-intent-launcher';
import appConfig from '../../app.json';

export interface AppUpdateInfo {
  hasUpdate: boolean;
  currentVersion: string;
  currentVersionCode: number;
  latestVersion: string;
  latestVersionCode?: number;
  releaseTitle: string;
  releaseNotes: string;
  downloadUrl: string;
  isDirectApk: boolean;
  apkSize?: number;
  publishedAt?: string;
  htmlUrl: string;
  source?: 'github-release' | 'repo-manifest' | 'repo-contents' | 'web' | 'none';
  checkFailed?: boolean;
  errorMessage?: string;
}

export interface DownloadProgress {
  percent: number; // 0 - 100
  downloadedMB: string;
  totalMB: string;
}

export type UpdateInstallStatus = 'launched' | 'canceled' | 'browser_fallback' | 'failed';

export interface UpdateDownloadResult {
  status: UpdateInstallStatus;
  localUri?: string;
  errorMessage?: string;
}

// GitHub repo coordinates
const GITHUB_OWNER = 'ImBajrangi';
const GITHUB_REPO = 'Dinank-v2.0';
const GITHUB_RELEASES_LATEST_URL = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;
const GITHUB_RELEASES_LIST_URL = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases?per_page=5`;
const GITHUB_MANIFEST_URL = `https://raw.githubusercontent.com/${GITHUB_OWNER}/${GITHUB_REPO}/main/version.json`;
const GITHUB_APP_JSON_URL = `https://raw.githubusercontent.com/${GITHUB_OWNER}/${GITHUB_REPO}/main/app.json`;
const GITHUB_RELEASE_DIR_URL = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/release`;
const GITHUB_RELEASES_PAGE = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`;
const GITHUB_REPO_PAGE = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}`;

export const CURRENT_APP_VERSION = appConfig.expo?.version || '2.2.0';
export const CURRENT_VERSION_CODE = appConfig.expo?.android?.versionCode || 11;

// In-memory cache to prevent spamming GitHub API on launch
let lastCheckTime = 0;
let cachedUpdateInfo: AppUpdateInfo | null = null;
const CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes
const REQUEST_TIMEOUT_MS = 10000;
const MIN_VALID_APK_BYTES = 100 * 1024; // 100 KB minimum to reject HTML/404 responses

/**
 * Compare two semver strings: '2.2.0' > '2.0.8' => true
 */
export function isVersionNewer(latest: string, current: string): boolean {
  const normalize = (v: string) =>
    v
      .replace(/^v/i, '')
      .split('-')[0]
      .trim()
      .split('.')
      .map((n) => parseInt(n, 10) || 0);

  const v1 = normalize(latest);
  const v2 = normalize(current);

  const len = Math.max(v1.length, v2.length);
  for (let i = 0; i < len; i++) {
    const a = v1[i] || 0;
    const b = v2[i] || 0;
    if (a > b) return true;
    if (a < b) return false;
  }
  return false;
}

function isApkUrl(url: string): boolean {
  return /\.apk(\?.*)?$/i.test((url || '').trim());
}

async function fetchWithTimeout(
  url: string,
  headers: Record<string, string> = {},
  timeoutMs: number = REQUEST_TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      headers,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

function buildUpToDateFallback(
  source: AppUpdateInfo['source'] = 'none',
  notes = 'You are running the latest version.'
): AppUpdateInfo {
  return {
    hasUpdate: false,
    currentVersion: CURRENT_APP_VERSION,
    currentVersionCode: CURRENT_VERSION_CODE,
    latestVersion: CURRENT_APP_VERSION,
    latestVersionCode: CURRENT_VERSION_CODE,
    releaseTitle: `Dinank v${CURRENT_APP_VERSION}`,
    releaseNotes: notes,
    downloadUrl: GITHUB_RELEASES_PAGE,
    isDirectApk: false,
    htmlUrl: GITHUB_RELEASES_PAGE,
    source,
    checkFailed: false,
  };
}

export class AutoUpdateService {
  private static activeDownload: FileSystem.DownloadResumable | null = null;
  private static cancelRequested = false;

  /**
   * Check GitHub Releases first, then repo version.json manifest / app.json + release/ APK.
   * Never misreports network errors as "up to date".
   */
  static async checkForUpdates(forceRefresh = false): Promise<AppUpdateInfo> {
    if (Platform.OS === 'web') {
      return buildUpToDateFallback('web', 'Web build is running the latest live version.');
    }

    const now = Date.now();
    if (!forceRefresh && cachedUpdateInfo && !cachedUpdateInfo.checkFailed && now - lastCheckTime < CACHE_TTL_MS) {
      return cachedUpdateInfo;
    }

    const apiHeaders: Record<string, string> = {
      Accept: 'application/vnd.github.v3+json',
      'User-Agent': 'Dinank-App-Updater',
      ...(forceRefresh ? { 'Cache-Control': 'no-cache' } : {}),
    };

    try {
      // 1. Primary: GitHub Releases API (/releases/latest, then /releases list)
      let release: any = null;
      let releaseRes = await fetchWithTimeout(GITHUB_RELEASES_LATEST_URL, apiHeaders);

      if (releaseRes.ok) {
        release = await releaseRes.json();
      } else if (releaseRes.status === 404) {
        const listRes = await fetchWithTimeout(GITHUB_RELEASES_LIST_URL, apiHeaders);
        if (listRes.ok) {
          const releases = await listRes.json();
          if (Array.isArray(releases)) {
            release = releases.find((r: any) => r && !r.draft && !r.prerelease) ||
              releases.find((r: any) => r && !r.draft) ||
              null;
          }
        } else if (listRes.status !== 404) {
          throw new Error(`GitHub Releases API returned HTTP ${listRes.status}`);
        }
      } else {
        throw new Error(`GitHub Releases API returned HTTP ${releaseRes.status}`);
      }

      if (release) {
        const tagName: string = release.tag_name || '';
        const versionNumber = tagName.replace(/^v/i, '').trim() || CURRENT_APP_VERSION;
        const hasUpdate = isVersionNewer(versionNumber, CURRENT_APP_VERSION);

        let apkDownloadUrl = '';
        let apkSize = 0;

        if (Array.isArray(release.assets)) {
          const apkAsset = release.assets.find(
            (a: any) => typeof a?.name === 'string' && a.name.toLowerCase().endsWith('.apk')
          );
          if (apkAsset?.browser_download_url) {
            apkDownloadUrl = apkAsset.browser_download_url;
            apkSize = apkAsset.size || 0;
          }
        }

        const directApk = isApkUrl(apkDownloadUrl);
        const info: AppUpdateInfo = {
          hasUpdate,
          currentVersion: CURRENT_APP_VERSION,
          currentVersionCode: CURRENT_VERSION_CODE,
          latestVersion: versionNumber,
          releaseTitle: release.name || `Dinank v${versionNumber}`,
          releaseNotes: release.body || 'Performance enhancements and stability improvements.',
          downloadUrl: directApk ? apkDownloadUrl : (release.html_url || GITHUB_RELEASES_PAGE),
          isDirectApk: directApk,
          apkSize,
          publishedAt: release.published_at,
          htmlUrl: release.html_url || GITHUB_RELEASES_PAGE,
          source: 'github-release',
          checkFailed: false,
        };

        lastCheckTime = now;
        cachedUpdateInfo = info;
        return info;
      }

      // 2. Secondary: Direct repository version.json manifest
      const cacheBust = forceRefresh ? `?t=${now}` : '';
      const manifestRes = await fetchWithTimeout(`${GITHUB_MANIFEST_URL}${cacheBust}`, {
        'User-Agent': 'Dinank-App-Updater',
        ...(forceRefresh ? { 'Cache-Control': 'no-cache' } : {}),
      });

      if (manifestRes.ok) {
        const manifest = await manifestRes.json();
        const latestVer = String(manifest?.version || '').replace(/^v/i, '').trim();
        const latestCode = typeof manifest?.versionCode === 'number' ? manifest.versionCode : undefined;

        if (latestVer) {
          const hasUpdate =
            isVersionNewer(latestVer, CURRENT_APP_VERSION) ||
            (latestVer === CURRENT_APP_VERSION &&
              typeof latestCode === 'number' &&
              latestCode > CURRENT_VERSION_CODE);

          const rawApkUrl = String(manifest?.apkUrl || '').trim();
          const directApk = isApkUrl(rawApkUrl);

          const info: AppUpdateInfo = {
            hasUpdate,
            currentVersion: CURRENT_APP_VERSION,
            currentVersionCode: CURRENT_VERSION_CODE,
            latestVersion: latestVer,
            latestVersionCode: latestCode,
            releaseTitle: manifest?.releaseTitle || `Dinank v${latestVer}`,
            releaseNotes: manifest?.releaseNotes || 'Performance enhancements and bug fixes.',
            downloadUrl: directApk ? rawApkUrl : (manifest?.htmlUrl || GITHUB_RELEASES_PAGE),
            isDirectApk: directApk,
            apkSize: typeof manifest?.apkSize === 'number' ? manifest.apkSize : undefined,
            publishedAt: manifest?.publishedAt,
            htmlUrl: manifest?.htmlUrl || GITHUB_RELEASES_PAGE,
            source: 'repo-manifest',
            checkFailed: false,
          };

          lastCheckTime = now;
          cachedUpdateInfo = info;
          return info;
        }
      }

      // 3. Tertiary fallback: Remote app.json + /contents/release APK check
      const appJsonRes = await fetchWithTimeout(`${GITHUB_APP_JSON_URL}${cacheBust}`, {
        'User-Agent': 'Dinank-App-Updater',
      });
      if (appJsonRes.ok) {
        const remoteAppJson = await appJsonRes.json();
        const remoteVersion = String(remoteAppJson?.expo?.version || '').replace(/^v/i, '').trim();
        const remoteCode = remoteAppJson?.expo?.android?.versionCode;
        const hasUpdate =
          Boolean(remoteVersion) &&
          (isVersionNewer(remoteVersion, CURRENT_APP_VERSION) ||
            (remoteVersion === CURRENT_APP_VERSION &&
              typeof remoteCode === 'number' &&
              remoteCode > CURRENT_VERSION_CODE));

        let apkDownloadUrl = GITHUB_RELEASES_PAGE;
        let apkSize = 0;
        let directApk = false;

        if (hasUpdate) {
          const dirRes = await fetchWithTimeout(GITHUB_RELEASE_DIR_URL, apiHeaders);
          if (dirRes.ok) {
            const entries = await dirRes.json();
            if (Array.isArray(entries)) {
              const apks = entries.filter(
                (e: any) => typeof e?.name === 'string' && e.name.toLowerCase().endsWith('.apk') && e.download_url
              );
              const exact = apks.find((a: any) => a.name.includes(remoteVersion)) || apks[0];
              if (exact?.download_url) {
                apkDownloadUrl = exact.download_url;
                apkSize = exact.size || 0;
                directApk = isApkUrl(apkDownloadUrl);
              }
            }
          }
        }

        const info: AppUpdateInfo = {
          hasUpdate,
          currentVersion: CURRENT_APP_VERSION,
          currentVersionCode: CURRENT_VERSION_CODE,
          latestVersion: remoteVersion || CURRENT_APP_VERSION,
          latestVersionCode: typeof remoteCode === 'number' ? remoteCode : undefined,
          releaseTitle: `Dinank v${remoteVersion || CURRENT_APP_VERSION}`,
          releaseNotes: 'New Dinank release available.',
          downloadUrl: apkDownloadUrl,
          isDirectApk: directApk,
          apkSize,
          htmlUrl: GITHUB_RELEASES_PAGE,
          source: 'repo-contents',
          checkFailed: false,
        };

        lastCheckTime = now;
        cachedUpdateInfo = info;
        return info;
      }

      const upToDate = buildUpToDateFallback('none');
      lastCheckTime = now;
      cachedUpdateInfo = upToDate;
      return upToDate;
    } catch (error: any) {
      const msg =
        error?.name === 'AbortError'
          ? 'Update check timed out. Please verify your internet connection and try again.'
          : error?.message || 'Could not connect to GitHub to check for updates.';

      return {
        hasUpdate: false,
        currentVersion: CURRENT_APP_VERSION,
        currentVersionCode: CURRENT_VERSION_CODE,
        latestVersion: CURRENT_APP_VERSION,
        releaseTitle: 'Dinank',
        releaseNotes: '',
        downloadUrl: GITHUB_RELEASES_PAGE,
        isDirectApk: false,
        htmlUrl: GITHUB_REPO_PAGE,
        source: 'none',
        checkFailed: true,
        errorMessage: msg,
      };
    }
  }

  /**
   * Launch Android package installer directly from an already-downloaded local APK URI
   */
  static async launchInstaller(localUri: string): Promise<{ launched: boolean; errorMessage?: string }> {
    if (Platform.OS !== 'android') {
      return { launched: false, errorMessage: 'Direct APK installation is only available on Android.' };
    }

    try {
      const info = await FileSystem.getInfoAsync(localUri);
      if (!info.exists) {
        return { launched: false, errorMessage: 'Downloaded APK file was cleared from cache. Please download again.' };
      }

      const contentUri = await FileSystem.getContentUriAsync(localUri);
      await IntentLauncher.startActivityAsync('android.intent.action.VIEW', {
        data: contentUri,
        flags: 1, // Intent.FLAG_GRANT_READ_URI_PERMISSION
        type: 'application/vnd.android.package-archive',
      });

      return { launched: true };
    } catch (error: any) {
      const rawMsg = String(error?.message || error || '');
      if (rawMsg.includes('ActivityAlreadyStarted')) {
        return {
          launched: false,
          errorMessage: 'The Android installer is already open. Check your system dialogs or try again in a moment.',
        };
      }
      return {
        launched: false,
        errorMessage: 'Could not launch Android package installer. Please allow "Install unknown apps" for Dinank or open the release in your browser.',
      };
    }
  }

  /**
   * Open release webpage safely in device browser
   */
  static async openReleasePage(url: string): Promise<boolean> {
    try {
      await Linking.openURL(url || GITHUB_RELEASES_PAGE);
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Download the APK file with real-time progress and launch Android installer
   */
  static async downloadAndInstall(
    downloadUrl: string,
    onProgress: (progress: DownloadProgress) => void,
    options?: {
      isDirectApk?: boolean;
      expectedSizeBytes?: number;
      htmlUrl?: string;
    }
  ): Promise<UpdateDownloadResult> {
    const canDownloadApk =
      Platform.OS === 'android' &&
      (options?.isDirectApk ?? isApkUrl(downloadUrl));

    if (!canDownloadApk) {
      await this.openReleasePage(options?.htmlUrl || downloadUrl);
      return { status: 'browser_fallback' };
    }

    const fileUri = `${FileSystem.cacheDirectory}dinank-update.apk`;
    this.cancelRequested = false;

    try {
      // Clear any previous cached APK before fresh download
      const existing = await FileSystem.getInfoAsync(fileUri);
      if (existing.exists) {
        await FileSystem.deleteAsync(fileUri, { idempotent: true });
      }

      const progressCallback = (dp: FileSystem.DownloadProgressData) => {
        if (this.cancelRequested) return;
        const expectedBytes =
          dp.totalBytesExpectedToWrite > 0
            ? dp.totalBytesExpectedToWrite
            : options?.expectedSizeBytes || 0;

        if (expectedBytes > 0) {
          const ratio = dp.totalBytesWritten / expectedBytes;
          const percent = Math.min(100, Math.round(ratio * 100));
          const downloadedMB = (dp.totalBytesWritten / (1024 * 1024)).toFixed(1);
          const totalMB = (expectedBytes / (1024 * 1024)).toFixed(1);
          onProgress({ percent, downloadedMB, totalMB });
        } else {
          const downloadedMB = (dp.totalBytesWritten / (1024 * 1024)).toFixed(1);
          onProgress({ percent: 0, downloadedMB, totalMB: '...' });
        }
      };

      this.activeDownload = FileSystem.createDownloadResumable(
        downloadUrl,
        fileUri,
        {
          headers: {
            'User-Agent': 'Dinank-App-Updater',
          },
        },
        progressCallback
      );

      const result = await this.activeDownload.downloadAsync();
      this.activeDownload = null;

      // User canceled mid-download
      if (this.cancelRequested || !result || !result.uri) {
        await FileSystem.deleteAsync(fileUri, { idempotent: true }).catch(() => {});
        return { status: 'canceled' };
      }

      if (typeof result.status === 'number' && (result.status < 200 || result.status >= 300)) {
        await FileSystem.deleteAsync(result.uri, { idempotent: true }).catch(() => {});
        return {
          status: 'failed',
          errorMessage: `Update server returned HTTP ${result.status}. Please try opening the release in your browser.`,
        };
      }

      const downloadedInfo = await FileSystem.getInfoAsync(result.uri);
      if (
        !downloadedInfo.exists ||
        (typeof downloadedInfo.size === 'number' && downloadedInfo.size < MIN_VALID_APK_BYTES)
      ) {
        await FileSystem.deleteAsync(result.uri, { idempotent: true }).catch(() => {});
        return {
          status: 'failed',
          errorMessage: 'Downloaded update package was incomplete or invalid.',
        };
      }

      const installOutcome = await this.launchInstaller(result.uri);
      if (!installOutcome.launched) {
        return {
          status: 'failed',
          localUri: result.uri,
          errorMessage: installOutcome.errorMessage,
        };
      }

      return {
        status: 'launched',
        localUri: result.uri,
      };
    } catch (error: any) {
      this.activeDownload = null;
      if (this.cancelRequested) {
        await FileSystem.deleteAsync(fileUri, { idempotent: true }).catch(() => {});
        return { status: 'canceled' };
      }

      return {
        status: 'failed',
        errorMessage: error?.message || 'Failed to download the update package.',
      };
    }
  }

  /**
   * Cancel active download if user closes modal or taps Cancel
   */
  static async cancelDownload() {
    this.cancelRequested = true;
    if (this.activeDownload) {
      try {
        await this.activeDownload.cancelAsync();
      } catch (e) {}
      this.activeDownload = null;
    }
  }
}

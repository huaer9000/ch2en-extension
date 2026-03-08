/**
 * 后台翻译服务。
 * 负责调用第三方翻译接口，并在主服务失败时回退到备用服务。
 */
(function initBackgroundTranslator() {
  const CACHE_STORAGE_KEY = 'translationCacheV1';
  const EMAIL_STORAGE_KEY = 'mymemoryContactEmail';
  const EMAIL_PROMPT_REQUIRED_KEY = 'emailPromptRequired';
  const CACHE_TTL_MS = 1000 * 60 * 60 * 24 * 30;
  const CACHE_MAX_ENTRIES = 500;

  /**
   * 正在进行中的翻译请求。
   * 用于合并完全相同文本的并发请求，避免短时间内重复打接口。
   * @type {Map<string, Promise<{ translatedText: string, provider: string, fromCache?: boolean }>>}
   */
  const pendingTranslations = new Map();

  /**
   * 生成缓存键。
   * @param {string} text 待翻译文本。
   * @returns {string}
   */
  function getCacheKey(text) {
    return `zh:en:${text.trim()}`;
  }

  /**
   * 创建带错误码的错误对象。
   * @param {string} code 错误码。
   * @param {string} message 错误消息。
   * @returns {Error & { code: string }}
   */
  function createTranslateError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
  }

  /**
   * 判断错误是否为指定错误码。
   * @param {unknown} error 错误对象。
   * @param {string} code 错误码。
   * @returns {boolean}
   */
  function hasErrorCode(error, code) {
    return Boolean(
      error &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === code
    );
  }

  /**
   * 读取用户配置的联系邮箱。
   * @returns {Promise<string>}
   */
  async function getConfiguredEmail() {
    const result = await chrome.storage.local.get(EMAIL_STORAGE_KEY);
    return `${result[EMAIL_STORAGE_KEY] || ''}`.trim();
  }

  /**
   * 更新扩展按钮上的提醒徽标。
   * @param {boolean} shouldWarn 是否显示提醒。
   * @returns {Promise<void>}
   */
  async function updateActionBadge(shouldWarn) {
    await chrome.action.setBadgeBackgroundColor({
      color: '#d93025'
    });
    await chrome.action.setBadgeText({
      text: shouldWarn ? '!' : ''
    });
  }

  /**
   * 持久化邮箱提醒状态，并同步更新徽标。
   * @param {boolean} shouldPrompt 是否提示用户填写邮箱。
   * @returns {Promise<void>}
   */
  async function setEmailPromptRequired(shouldPrompt) {
    await chrome.storage.local.set({
      [EMAIL_PROMPT_REQUIRED_KEY]: shouldPrompt
    });
    await updateActionBadge(shouldPrompt);
  }

  /**
   * 读取完整缓存表。
   * @returns {Promise<Record<string, { translatedText: string, provider: string, createdAt: number, updatedAt: number }>>}
   */
  async function readCacheStore() {
    const result = await chrome.storage.local.get(CACHE_STORAGE_KEY);
    return result[CACHE_STORAGE_KEY] || {};
  }

  /**
   * 写入完整缓存表。
   * @param {Record<string, { translatedText: string, provider: string, createdAt: number, updatedAt: number }>} cacheStore 缓存内容。
   * @returns {Promise<void>}
   */
  async function writeCacheStore(cacheStore) {
    await chrome.storage.local.set({
      [CACHE_STORAGE_KEY]: cacheStore
    });
  }

  /**
   * 清理过期缓存与超量缓存。
   * @param {Record<string, { translatedText: string, provider: string, createdAt: number, updatedAt: number }>} cacheStore 缓存内容。
   * @returns {Record<string, { translatedText: string, provider: string, createdAt: number, updatedAt: number }>}
   */
  function pruneCacheStore(cacheStore) {
    const now = Date.now();
    const entries = Object.entries(cacheStore).filter(([, value]) => {
      return now - value.updatedAt <= CACHE_TTL_MS;
    });

    entries.sort((left, right) => right[1].updatedAt - left[1].updatedAt);

    return Object.fromEntries(entries.slice(0, CACHE_MAX_ENTRIES));
  }

  /**
   * 读取缓存中的翻译结果。
   * @param {string} text 待翻译文本。
   * @returns {Promise<{ translatedText: string, provider: string } | null>}
   */
  async function getCachedTranslation(text) {
    const cacheKey = getCacheKey(text);
    const cacheStore = await readCacheStore();
    const cacheEntry = cacheStore[cacheKey];

    if (!cacheEntry) {
      return null;
    }

    const isExpired = Date.now() - cacheEntry.updatedAt > CACHE_TTL_MS;
    if (isExpired) {
      delete cacheStore[cacheKey];
      await writeCacheStore(cacheStore);
      return null;
    }

    return {
      translatedText: cacheEntry.translatedText,
      provider: cacheEntry.provider
    };
  }

  /**
   * 写入翻译缓存。
   * @param {string} text 原始文本。
   * @param {string} translatedText 翻译结果。
   * @param {string} provider 翻译服务提供方。
   * @returns {Promise<void>}
   */
  async function saveCachedTranslation(text, translatedText, provider) {
    const cacheKey = getCacheKey(text);
    const cacheStore = await readCacheStore();
    const now = Date.now();
    const existingEntry = cacheStore[cacheKey];

    cacheStore[cacheKey] = {
      translatedText,
      provider,
      createdAt: existingEntry?.createdAt || now,
      updatedAt: now
    };

    await writeCacheStore(pruneCacheStore(cacheStore));
  }

  /**
   * 使用 MyMemory 执行翻译。
   * @param {string} text 待翻译文本。
   * @param {string} email 用户配置的联系邮箱。
   * @returns {Promise<string>}
   */
  async function translateWithMyMemory(text, email) {
    let url =
      `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}` +
      `&langpair=${encodeURIComponent('zh-CN|en')}`;

    if (email) {
      url += `&de=${encodeURIComponent(email)}`;
    }

    const response = await fetch(url);
    if (!response.ok) {
      throw createTranslateError(
        'MYMEMORY_HTTP_ERROR',
        `MyMemory HTTP ${response.status}`
      );
    }

    const data = await response.json();
    if (data.responseStatus === 429 || data.responseStatus === 403) {
      throw createTranslateError(
        'MYMEMORY_RATE_LIMITED',
        'MyMemory quota exceeded'
      );
    }

    const translatedText = data.responseData?.translatedText?.trim();
    if (!translatedText) {
      throw createTranslateError(
        'MYMEMORY_EMPTY_RESULT',
        'MyMemory empty result'
      );
    }

    return translatedText;
  }

  /**
   * 使用 LibreTranslate 作为回退方案。
   * @param {string} text 待翻译文本。
   * @returns {Promise<string>}
   */
  async function translateWithLibre(text) {
    const response = await fetch('https://libretranslate.com/translate', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        q: text,
        source: 'zh',
        target: 'en',
        format: 'text',
        api_key: ''
      })
    });

    if (!response.ok) {
      throw createTranslateError(
        'LIBRE_HTTP_ERROR',
        `LibreTranslate HTTP ${response.status}`
      );
    }

    const data = await response.json();
    const translatedText = data.translatedText?.trim();
    if (!translatedText) {
      throw createTranslateError(
        'LIBRE_EMPTY_RESULT',
        'LibreTranslate empty result'
      );
    }

    return translatedText;
  }

  /**
   * 统一翻译入口，按优先级依次尝试不同服务。
   * @param {string} text 待翻译文本。
   * @returns {Promise<{ translatedText: string, provider: string, fromCache?: boolean }>}
   */
  async function translateText(text) {
    const cachedResult = await getCachedTranslation(text);
    if (cachedResult) {
      return {
        ...cachedResult,
        fromCache: true
      };
    }

    const configuredEmail = await getConfiguredEmail();

    try {
      const translatedText = await translateWithMyMemory(text, configuredEmail);
      await saveCachedTranslation(text, translatedText, 'MyMemory');
      await setEmailPromptRequired(false);
      return {
        translatedText,
        provider: 'MyMemory'
      };
    } catch (myMemoryError) {
      console.warn('[translate] MyMemory failed:', myMemoryError);
      const shouldSuggestEmail =
        hasErrorCode(myMemoryError, 'MYMEMORY_RATE_LIMITED') &&
        !configuredEmail;

      if (shouldSuggestEmail) {
        await setEmailPromptRequired(true);
      }

      try {
        const translatedText = await translateWithLibre(text);
        await saveCachedTranslation(text, translatedText, 'LibreTranslate');
        return {
          translatedText,
          provider: 'LibreTranslate'
        };
      } catch (libreError) {
        if (shouldSuggestEmail) {
          throw createTranslateError(
            'EMAIL_REQUIRED_FOR_HIGHER_LIMIT',
            'MyMemory hit the request limit. Configure your own email to get a higher limit.'
          );
        }

        throw libreError;
      }
    }
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type !== 'TRANSLATE_TEXT') {
      return false;
    }

    const text = `${message.text || ''}`.trim();
    if (!text) {
      sendResponse({
        ok: false,
        error: 'Empty text'
      });
      return false;
    }

    const cacheKey = getCacheKey(text);
    const translationTask = pendingTranslations.get(cacheKey) || translateText(text);

    pendingTranslations.set(cacheKey, translationTask);

    translationTask
      .then((result) => {
        console.info('[translate] success', {
          provider: result.provider,
          fromCache: result.fromCache === true,
          tabId: sender.tab?.id
        });
        sendResponse({
          ok: true,
          ...result
        });
      })
      .catch((error) => {
        console.error('[translate] all providers failed:', error);
        sendResponse({
          ok: false,
          error: error instanceof Error ? error.message : 'Unknown error',
          errorCode:
            error && typeof error === 'object' && 'code' in error
              ? error.code
              : 'UNKNOWN_ERROR'
        });
      })
      .finally(() => {
        const currentTask = pendingTranslations.get(cacheKey);
        if (currentTask === translationTask) {
          pendingTranslations.delete(cacheKey);
        }
      });

    return true;
  });

  /**
   * 启动时恢复徽标状态。
   * @returns {Promise<void>}
   */
  async function initializeBadgeState() {
    const result = await chrome.storage.local.get(EMAIL_PROMPT_REQUIRED_KEY);
    await updateActionBadge(result[EMAIL_PROMPT_REQUIRED_KEY] === true);
  }

  /**
   * 将内容脚本注入到当前已打开的普通网页标签页。
   * 这样在扩展首次安装或重新加载后，用户无需手动刷新页面也能立即测试。
   * @returns {Promise<void>}
   */
  async function injectContentScriptIntoOpenTabs() {
    const tabs = await chrome.tabs.query({});

    for (const tab of tabs) {
      if (!tab.id || !tab.url || !/^https?:\/\//.test(tab.url)) {
        continue;
      }

      try {
        await chrome.scripting.executeScript({
          target: {
            tabId: tab.id,
            allFrames: true
          },
          files: ['src/content.js']
        });
      } catch (error) {
        console.warn('[inject] failed:', {
          tabId: tab.id,
          url: tab.url,
          error
        });
      }
    }
  }

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local' || !changes[EMAIL_PROMPT_REQUIRED_KEY]) {
      return;
    }

    void updateActionBadge(changes[EMAIL_PROMPT_REQUIRED_KEY].newValue === true);
  });

  chrome.runtime.onInstalled.addListener(() => {
    void injectContentScriptIntoOpenTabs();
  });

  void initializeBadgeState();
})();

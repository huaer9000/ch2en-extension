/**
 * 页面内容脚本。
 * 负责检测中文选区、展示悬浮按钮，并在翻译完成后替换原始内容。
 */
(function initSelectionTranslator() {
  const BUBBLE_ID = 'tab-translate-bubble';
  const BUBBLE_TEXT = '转英文';
  const ENABLED_STORAGE_KEY = 'extensionEnabled';

  if (document.getElementById(BUBBLE_ID)) {
    return;
  }

  /** @type {boolean} 是否启用转英文功能，默认 true */
  let isEnabled = true;

  chrome.storage.local.get(ENABLED_STORAGE_KEY, (result) => {
    isEnabled = result[ENABLED_STORAGE_KEY] !== false;
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local' || !changes[ENABLED_STORAGE_KEY]) {
      return;
    }
    isEnabled = changes[ENABLED_STORAGE_KEY].newValue !== false;
    if (!isEnabled) {
      hideBubble();
    }
  });

  /** @type {string} */
  let lastSelection = '';

  /** @type {HTMLInputElement | HTMLTextAreaElement | HTMLElement | null} */
  let activeElement = null;

  /** @type {number | null} */
  let inputSelectionStart = null;

  /** @type {number | null} */
  let inputSelectionEnd = null;

  /** @type {Range | null} */
  let savedRange = null;

  /** @type {number | null} */
  let updateTimerId = null;

  /**
   * 翻译失败时返回给页面的错误对象。
   * @typedef {object} TranslationFailure
   * @property {string} message 错误消息。
   * @property {string} code 错误码。
   */

  const style = document.createElement('style');
  style.textContent = `
    #${BUBBLE_ID} {
      position: fixed;
      z-index: 2147483647;
      background: #ffffff;
      color: #0891b2;
      padding: 6px 14px;
      border-radius: 6px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      box-shadow: 0 2px 12px rgba(0, 0, 0, 0.12);
      border: 1px solid #0891b2;
      display: none;
      user-select: none;
      transition: 0.15s ease;
      font-family: ui-monospace, "SF Mono", monospace;
      line-height: 1.4;
      white-space: nowrap;
    }

    #${BUBBLE_ID}:hover {
      transform: scale(1.03);
      background: #f0fdfa;
      box-shadow: 0 4px 16px rgba(8, 145, 178, 0.2);
    }

    #${BUBBLE_ID}:active {
      transform: scale(0.98);
    }
  `;
  document.head.appendChild(style);

  const bubble = document.createElement('div');
  bubble.id = BUBBLE_ID;
  bubble.innerText = BUBBLE_TEXT;
  bubble.setAttribute('role', 'button');
  bubble.setAttribute('aria-label', '将中文翻译为英文');
  document.body.appendChild(bubble);

  /**
   * 判断元素是否为文本输入控件。
   * @param {Element | null} element 目标元素。
   * @returns {element is HTMLInputElement | HTMLTextAreaElement}
   */
  function isTextInputElement(element) {
    return (
      element instanceof HTMLInputElement ||
      element instanceof HTMLTextAreaElement
    );
  }

  /**
   * 判断文本中是否包含中文。
   * @param {string} text 待检测文本。
   * @returns {boolean}
   */
  function containsChinese(text) {
    return /[\u3400-\u9fff]/.test(text);
  }

  /**
   * 判断元素是否处于可编辑上下文中。
   * @param {Element | null} element 目标元素。
   * @returns {boolean}
   */
  function isEditableContext(element) {
    if (!element) {
      return false;
    }

    if (isTextInputElement(element)) {
      return true;
    }

    if (element.isContentEditable) {
      return true;
    }

    if (element.closest && element.closest('[contenteditable=""], [contenteditable="true"]')) {
      return true;
    }

    return false;
  }

  /**
   * 隐藏悬浮按钮。
   * @returns {void}
   */
  function hideBubble() {
    bubble.style.display = 'none';
  }

  /**
   * 在指定坐标显示悬浮按钮。
   * @param {number} left X 坐标。
   * @param {number} top Y 坐标。
   * @returns {void}
   */
  function showBubble(left, top) {
    const margin = 10;
    const maxLeft = window.innerWidth - 120;
    const x = Math.min(Math.max(left, margin), Math.max(maxLeft, margin));
    const y = Math.max(top, margin);

    bubble.style.left = `${x}px`;
    bubble.style.top = `${y}px`;
    bubble.style.display = 'block';
  }

  /**
   * 读取输入框或文本域中的选区信息。
   * @param {Element | null} element 当前活动元素。
   * @returns {{ text: string, start: number, end: number } | null}
   */
  function getInputSelectionInfo(element) {
    if (!isTextInputElement(element)) {
      return null;
    }

    const start = element.selectionStart;
    const end = element.selectionEnd;
    if (start === null || end === null || start === end) {
      return null;
    }

    return {
      text: element.value.slice(start, end).trim(),
      start,
      end
    };
  }

  /**
   * 查找当前选区所在的可编辑容器。
   * @param {Selection} selection 当前选区。
   * @returns {HTMLElement | null}
   */
  function getEditableHost(selection) {
    const node = selection.anchorNode;
    if (!node) {
      return null;
    }

    const element =
      node instanceof Element ? node : node.parentElement;

    return element?.closest('[contenteditable=""], [contenteditable="true"]') || null;
  }

  /**
   * 保存当前可替换的选区，并决定按钮位置。
   * @returns {void}
   */
  function updateSelectionState() {
    if (!isEnabled) {
      lastSelection = '';
      activeElement = null;
      inputSelectionStart = null;
      inputSelectionEnd = null;
      savedRange = null;
      hideBubble();
      return;
    }

    const active = document.activeElement;

    if (!isEditableContext(active)) {
      lastSelection = '';
      activeElement = null;
      inputSelectionStart = null;
      inputSelectionEnd = null;
      savedRange = null;
      hideBubble();
      return;
    }

    const inputInfo = getInputSelectionInfo(active);

    if (inputInfo && containsChinese(inputInfo.text)) {
      const rect = active.getBoundingClientRect();
      lastSelection = inputInfo.text;
      activeElement = active;
      inputSelectionStart = inputInfo.start;
      inputSelectionEnd = inputInfo.end;
      savedRange = null;
      showBubble(rect.right - 90, rect.top - 38);
      return;
    }

    const selection = window.getSelection();
    const selectedText = selection?.toString().trim() || '';

    if (!selection || !selectedText || !containsChinese(selectedText) || selection.rangeCount === 0) {
      lastSelection = '';
      activeElement = null;
      inputSelectionStart = null;
      inputSelectionEnd = null;
      savedRange = null;
      hideBubble();
      return;
    }

    const editableHost = getEditableHost(selection);
    if (!editableHost) {
      lastSelection = '';
      activeElement = null;
      savedRange = null;
      hideBubble();
      return;
    }

    const range = selection.getRangeAt(0).cloneRange();
    const rect = range.getBoundingClientRect();

    lastSelection = selectedText;
    activeElement = editableHost;
    inputSelectionStart = null;
    inputSelectionEnd = null;
    savedRange = range;
    showBubble(rect.left, rect.top - 38);
  }

  /**
   * 对频繁触发的事件做短延迟，避免在原生选区更新前读取过早。
   * @returns {void}
   */
  function scheduleSelectionUpdate() {
    if (updateTimerId !== null) {
      window.clearTimeout(updateTimerId);
    }

    updateTimerId = window.setTimeout(() => {
      updateTimerId = null;
      updateSelectionState();
    }, 16);
  }

  /**
   * 请求后台执行翻译。
   * @param {string} text 待翻译文本。
   * @returns {Promise<{ translatedText: string, provider: string, fromCache?: boolean }>}
   */
  function requestTranslation(text) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(
        {
          type: 'TRANSLATE_TEXT',
          text
        },
        (response) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
            return;
          }

          if (!response?.ok) {
            /** @type {TranslationFailure} */
            const failure = {
              message: response?.error || 'Translation failed',
              code: response?.errorCode || 'UNKNOWN_ERROR'
            };
            reject(failure);
            return;
          }

          resolve({
            translatedText: response.translatedText,
            provider: response.provider,
            fromCache: response.fromCache === true
          });
        }
      );
    });
  }

  /**
   * 根据错误码展示更合适的用户提示。
   * @param {unknown} error 翻译错误。
   * @returns {void}
   */
  function notifyTranslationError(error) {
    const message =
      error && typeof error === 'object' && 'message' in error
        ? String(error.message)
        : '';

    if (message.includes('Extension context invalidated')) {
      window.alert('扩展已更新或已重载，请刷新当前页面后再使用转英文功能。');
      return;
    }

    const errorCode =
      error && typeof error === 'object' && 'code' in error
        ? `${error.code}`
        : 'UNKNOWN_ERROR';

    if (errorCode === 'EMAIL_REQUIRED_FOR_HIGHER_LIMIT') {
      window.alert(
        '当前免费额度已触发限制。请点击浏览器工具栏中的扩展图标，填写你自己的邮箱，以获取更高的 MyMemory 翻译额度。'
      );
      return;
    }

    window.alert('翻译服务暂时不可用，请稍后重试。');
  }

  /**
   * 将翻译结果写回原始位置。
   * @param {string} newText 翻译后的文本。
   * @returns {void}
   */
  function replaceSelectedText(newText) {
    if (
      isTextInputElement(activeElement) &&
      inputSelectionStart !== null &&
      inputSelectionEnd !== null
    ) {
      const currentValue = activeElement.value;
      activeElement.value =
        currentValue.slice(0, inputSelectionStart) +
        newText +
        currentValue.slice(inputSelectionEnd);
      activeElement.dispatchEvent(new Event('input', { bubbles: true }));
      activeElement.focus();

      const cursor = inputSelectionStart + newText.length;
      activeElement.setSelectionRange(cursor, cursor);
      return;
    }

    if (savedRange) {
      savedRange.deleteContents();
      savedRange.insertNode(document.createTextNode(newText));

      const selection = window.getSelection();
      selection?.removeAllRanges();
      savedRange.collapse(false);
      selection?.addRange(savedRange);

      if (activeElement?.isContentEditable) {
        activeElement.dispatchEvent(new InputEvent('input', { bubbles: true }));
      }
    }
  }

  /**
   * 执行翻译并替换当前选中的文本。
   * @returns {Promise<void>}
   */
  async function translateAndReplace() {
    const textToTranslate = lastSelection;
    if (!textToTranslate) {
      return;
    }

    bubble.innerText = '翻译中...';
    bubble.style.pointerEvents = 'none';

    try {
      const result = await requestTranslation(textToTranslate);
      replaceSelectedText(result.translatedText);
    } catch (error) {
      console.error('[translate] failed:', error);
      notifyTranslationError(error);
    } finally {
      hideBubble();
      bubble.innerText = BUBBLE_TEXT;
      bubble.style.pointerEvents = 'auto';
    }
  }

  bubble.addEventListener('mousedown', (event) => {
    event.preventDefault();
    event.stopPropagation();
    void translateAndReplace();
  });

  /** @type {boolean} */
  let modifierClean = false;

  /** @type {number} */
  let lastTriggerTime = 0;

  const DEBOUNCE_MS = 600;

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Meta' || event.key === 'Control') {
      if (!event.repeat) {
        modifierClean = true;
      }
      return;
    }

    modifierClean = false;
  }, true);

  document.addEventListener('keyup', (event) => {
    if (event.key === 'Meta' || event.key === 'Control') {
      if (modifierClean && isEnabled) {
        modifierClean = false;

        const now = Date.now();
        if (now - lastTriggerTime < DEBOUNCE_MS) {
          return;
        }
        lastTriggerTime = now;

        updateSelectionState();
        if (lastSelection) {
          void translateAndReplace();
        }
      } else {
        modifierClean = false;
      }
      return;
    }

    scheduleSelectionUpdate();
  }, true);

  document.addEventListener('mouseup', scheduleSelectionUpdate);
  document.addEventListener('selectionchange', scheduleSelectionUpdate);
  document.addEventListener('mousedown', (event) => {
    modifierClean = false;

    if (event.target instanceof Element && event.target.id === BUBBLE_ID) {
      return;
    }

    hideBubble();
  });

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === 'TRIGGER_TRANSLATE') {
      updateSelectionState();
      if (lastSelection) {
        void translateAndReplace();
      }
    }
  });

  console.info('中文转英文替换扩展已就绪');
})();

/**
 * 扩展工具栏弹出面板。
 * 负责读取、保存和清空用户填写的 MyMemory 联系邮箱。
 */
(function initPopup() {
  const EMAIL_STORAGE_KEY = 'mymemoryContactEmail';
  const EMAIL_PROMPT_REQUIRED_KEY = 'emailPromptRequired';
  const ENABLED_STORAGE_KEY = 'extensionEnabled';

  /** @type {HTMLInputElement | null} */
  const enabledToggle = document.getElementById('enabled-toggle');

  /** @type {HTMLFormElement | null} */
  const form = document.getElementById('email-form');

  /** @type {HTMLInputElement | null} */
  const emailInput = document.getElementById('email-input');

  /** @type {HTMLButtonElement | null} */
  const clearButton = document.getElementById('clear-button');

  /** @type {HTMLParagraphElement | null} */
  const statusText = document.getElementById('status-text');

  if (!form || !emailInput || !clearButton || !statusText) {
    return;
  }

  /**
   * 读取并同步开关状态。
   * @returns {Promise<void>}
   */
  async function loadEnabledState() {
    const result = await chrome.storage.local.get(ENABLED_STORAGE_KEY);
    const enabled = result[ENABLED_STORAGE_KEY] !== false;
    if (enabledToggle) {
      enabledToggle.checked = enabled;
    }
  }

  /**
   * 保存开关状态。
   * @param {boolean} enabled 是否启用。
   * @returns {Promise<void>}
   */
  async function saveEnabledState(enabled) {
    await chrome.storage.local.set({ [ENABLED_STORAGE_KEY]: enabled });
  }

  if (enabledToggle) {
    enabledToggle.addEventListener('change', () => {
      void saveEnabledState(enabledToggle.checked);
    });
  }

  /**
   * 更新状态文案。
   * @param {string} message 展示给用户的消息。
   * @param {'success' | 'error' | 'default'} tone 状态类型。
   * @returns {void}
   */
  function setStatus(message, tone) {
    statusText.textContent = message;
    statusText.classList.remove('status-success', 'status-error');

    if (tone === 'success') {
      statusText.classList.add('status-success');
    }

    if (tone === 'error') {
      statusText.classList.add('status-error');
    }
  }

  /**
   * 校验邮箱格式。
   * @param {string} email 待校验的邮箱。
   * @returns {boolean}
   */
  function isValidEmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  }

  /**
   * 从本地存储加载已保存的邮箱。
   * @returns {Promise<void>}
   */
  async function loadSavedEmail() {
    const result = await chrome.storage.local.get(EMAIL_STORAGE_KEY);
    const savedEmail = `${result[EMAIL_STORAGE_KEY] || ''}`.trim();
    emailInput.value = savedEmail;

    if (savedEmail) {
      setStatus('邮箱已生效', 'success');
      return;
    }

    setStatus('', 'default');
  }

  /**
   * 保存邮箱并清除提醒徽标。
   * @param {string} email 用户输入的邮箱。
   * @returns {Promise<void>}
   */
  async function saveEmail(email) {
    await chrome.storage.local.set({
      [EMAIL_STORAGE_KEY]: email,
      [EMAIL_PROMPT_REQUIRED_KEY]: false
    });

    await chrome.action.setBadgeText({
      text: ''
    });

    setStatus('已保存，翻译额度已提升', 'success');
  }

  /**
   * 清空邮箱配置。
   * @returns {Promise<void>}
   */
  async function clearEmail() {
    await chrome.storage.local.set({
      [EMAIL_STORAGE_KEY]: '',
      [EMAIL_PROMPT_REQUIRED_KEY]: false
    });
    emailInput.value = '';
    setStatus('已清空', 'default');
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();

    const email = emailInput.value.trim();
    if (!email) {
      setStatus('请输入邮箱地址', 'error');
      return;
    }

    if (!isValidEmail(email)) {
      setStatus('邮箱格式不正确', 'error');
      return;
    }

    void saveEmail(email);
  });

  clearButton.addEventListener('click', () => {
    void clearEmail();
  });

  void loadSavedEmail();
  void loadEnabledState();
})();

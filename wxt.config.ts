import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';

/**
 * Vesper 工程配置（VESPEER.md 第 6/7 节）。
 *
 * 权限说明（备商店审核，逐项有用途）：
 * - storage：保存用户方案/站点/设置到 chrome.storage.local（D4，不用 sync）。
 * - contextMenus：右键"用 Vesper 脱敏选中文本"。
 * - sidePanel：侧边栏形态的工作台。
 * - scripting：按"已启用且已授权"的站点动态注册 content script（D5 最小权限的
 *   实现手段；文档第 7 节未列出，属文档未覆盖细节，按最小权限原则补充）。
 * - activeTab：Popup 显示"当前标签页站点拦截状态"时读取活动标签 URL。
 * - clipboardWrite：insertText 回填失败时把脱敏结果写入剪贴板兜底（文档 4.6 护栏：
 *   任何情况下不让用户丢失文本）。异步 navigator.clipboard.writeText 在 content script
 *   非用户手势上下文会失败，此权限确保剪贴板兜底链可靠。
 * - offscreen：启动扩展自带的离线 Web Worker，用于较长文本与自定义正则的隔离脱敏。
 * - alarms：MV3 后台每分钟唤醒一次，清理闲置超过 30 分钟的会话级稳定随机令牌映射。
 * - optional_host_permissions（全主机通配）：默认按域名逐个申请；
 *   用户主动开启全局模式时可申请全局通配权限整体授权（D5 修订）。
 *
 * 禁止项（文档第 7 节）：tabs 全量、webRequest、clipboardRead、默认远程主机权限。
 */
export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  vite: () => ({
    plugins: [tailwindcss()],
  }),
  manifest: {
    name: 'Vesper',
    short_name: 'Vesper',
    description:
      'Redact sensitive data locally before pasting into AI platforms. Zero servers, zero uploads, zero tracking.',
    homepage_url: 'https://github.com/K1ngfy/vesper',
    minimum_chrome_version: '116',
    permissions: [
      'storage',
      'contextMenus',
      'sidePanel',
      'scripting',
      'activeTab',
      'clipboardWrite',
      'offscreen',
      'alarms',
    ],
    optional_host_permissions: ['*://*/*'],
    commands: {
      'open-workbench': {
        suggested_key: { default: 'Ctrl+Shift+M', mac: 'Command+Shift+M' },
        description: 'Open Vesper Workbench',
      },
    },
    // Manifest icon paths must be relative to extension root (no leading /), with explicit action.default_icon.
    icons: {
      16: 'icon/16.png',
      32: 'icon/32.png',
      48: 'icon/48.png',
      96: 'icon/96.png',
      128: 'icon/128.png',
    },
    action: {
      default_title: 'Vesper',
      default_icon: {
        16: 'icon/16.png',
        32: 'icon/32.png',
        48: 'icon/48.png',
        128: 'icon/128.png',
      },
    },
  },
});

// 插件的数据都放在 DSH 家目录下，绝不写进插件包目录（装进 node_modules 后可能只读，升级还会被覆盖）。
// 用函数而不是常量：测试里要在用例之间切换环境变量。
import os from 'node:os'
import path from 'node:path'

/** DSH 家目录：$DSH_HOME，默认 ~/.dsh */
export const dshHome = () => process.env.DSH_HOME || path.join(os.homedir(), '.dsh')

/** 插件数据目录：$TT_FISH_HOME（测试 / 便携安装用），默认 <DSH_HOME>/tt-fish */
export const dataDir = () => process.env.TT_FISH_HOME || path.join(dshHome(), 'tt-fish')

/** 配置文件（不含任何凭据——登录态只存在浏览器 profile 里） */
export const configPath = () => process.env.TT_FISH_CONFIG || path.join(dshHome(), 'tt-fish.config.json')

/** 数据目录下的文件 */
export const dataFile = (name) => path.join(dataDir(), name)

/** 浏览器 profile：登录态就在这里，不要提交、不要分享 */
export const browserProfileDir = () => dataFile('browser-profile')

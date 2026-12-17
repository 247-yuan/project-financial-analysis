# 衡策 · 项目财务评估

从参数录入到评估报告的一体化项目财务测算工具。所有计算和报告生成均在浏览器本地完成，无需服务器。

## 在线访问

https://247-yuan.github.io/project-financial-analysis/

## 功能

- 11 个财务参数模块：实时录入、校验与试算
- 评估报告：核心结论、财务指标、风险提示、测算附表
- 一键导出：Word、Excel、HTML，以及打印/另存为 PDF
- 响应式界面：适配桌面与移动端
- 本地自动保存与多情景管理

## 本地运行

直接双击打开 `index.html` 即可；也可以在当前目录启动任意静态文件服务器。

## 目录结构

```text
index.html          页面入口
assets/             样式、脚本、图标
assets/app.js       页面交互与报告导出
assets/engine.js    财务测算引擎
assets/rules.js     参数规则与默认值
assets/charts.js    图表绘制
vendor/             Word / Excel 导出依赖
```

## 改了什么

<!-- 一两句话说清楚。为什么改比改了什么更重要。 -->

## 自查

- [ ] **零依赖没破**：没加 `pip install` / `npm install`，没引入构建步骤
- [ ] **AI 不参与打分**：分数与信号仍然只由 `skills.py` / `skills.js` 的规则产出
- [ ] **没有硬编码凭据**：没有 Key、token、私钥进版本库（`config.json` 仍在 `.gitignore` 里）
- [ ] 本地跑通：`python3 server.py` 能起，网页端能出完整分析
- [ ] 扩展跑通：`chrome://extensions/` 加载 `extension/`，悬浮窗能出完整分析

### 如果动了技能层或数据层

- [ ] **Python 与 JS 两版已同步改** —— 这个项目有两套等价实现，只改一边会让它们漂移
- [ ] 同一个 CA 在两边跑，六项技能分数与信号条数一致（贴上对照结果）

```
              Python    JS
ca_audit         --     --
early_buyers     --     --
smart_money      --     --
kline            --     --
x_narrative      --     --
catalyst         --     --
综合             --     --
```

### 如果动了扩展权限

- [ ] `manifest.json` 的 `host_permissions` 与 `server.py` 里 `PROXY_HOSTS` 白名单一致
      （本地验证走代理，两边不一致的话测出来的结论对扩展不成立）
- [ ] 新增域名的用途已写进 `extension/README.md` 的权限表

## 验证记录

<!-- 贴实际输出，不要只写"测过了"。截图或终端输出都行。 -->

# 私信（IM）消息流与交互定理

## 滚动与虚拟列表采集
- **列表容器** → 外层 `.messageMessageListwrapper`，内层滚动容器 `.messageMessageListlist`（`clientHeight > 100`，兜底首个 `scrollHeight > clientHeight + 24`）。
- **`column-reverse` 方向** → `getComputedStyle(el).flexDirection === 'column-reverse'` 时 `scrollTop = 0` 为最新，向历史滚动为**负值**，边界为 `-Math.max(0, scrollHeight - clientHeight)`（正向边界为 `0`）。
- **翻页与增长判定** → 单步 `0.75 * clientHeight`（留 25% 重叠防虚拟化漏行），边界容差 `2px`；行回收会使 `scrollHeight` 缩小，仅 `scrollHeight > prevH + 4` 算真实加载；采集后复位 `savedScrollTop + (isRev ? 0 : Math.max(0, scrollHeight - savedScrollHeight))`。
- **终止护栏** → 边界连续 `5` 轮无新增且高度未涨且无加载态 / 连续 `15` 轮无新增（抗像素抖动） / 卡片内 loading 占位卡住 `15` 轮 / 上限 `2000` 页；采集期间轮询 Fiber `curConversation.coreInfo.conversationId`，切换会话立即中止。

## 角色、会话与 Fiber 消息
- **`peerName` 链路** → `.RightPanelHeadertitle, .StackLayoutStackChatHeadertitle` → 活跃会话 `.conversationConversationItemcurConversation, .conversationConversationItemactive` 标题 → `.messageMessageListwrapper` Fiber（24 跳）`opponentUserProfile.{remarkName|remark|nickname|name}`。
- **`myUserId` 链路** → `window.__INITIAL_STATE__.user.userId` → `conversationId`（`0:1:<u1>:<u2>` 末尾两段剔除 `peerUid`）→ `localStorage` 键 `/^im_pref2:imsdk_preferences_(\d+):/` → 列表内 `msg.isMyMessage === true && msg.sender`。
- **`isSelf` 优先级** → `rawMsg.isMyMessage` 在部分对方消息上会误报 `true` → 必须优先 `myUserId && senderId ? senderId === myUserId`，缺失 UID 时才回退 `isFromMe` / `isMyMessage`。
- **Fiber 消息读取** → `[data-message-server-id]` 上查找 `__reactFiber$` 沿 `.return` 向上 24–28 跳读 `memoizedProps.{message|messageInfo|msg}`；时间戳须兼容秒（`< 1e11`）、毫秒、字符串、`Date`、protobuf Long `{low, high}`（`high * 4294967296 + (low >>> 0)`）及 `{seconds, nanos}`。
- **消息类型** → 撤回：`isRecalled || recalled || recallStatus === 1`；`1` 系统提示（`tips` + `template[]`，`extra.use_peer_user_name==='1'` 替 `peerName`）；`2/5/111` 图/表情；`7` 文本；`8` 视频分享 / `77` 图文（或 `image_count > 0`，ID 为 `itemId|aweme_id|awemeId|group_id`，封面 `cover_url_v2`/`cover_url`，头像 `content_thumb`）；`105` 引用评论；`168` 非视频卡（类型 8 兜底必须忽略）。

## 表态、右键菜单与视频封面兜底
- **表态生效态（`msg.property`）** → 键前缀 `"se:"` / `"e:"`；`deleted === true || Number(deleted) === 1 || Number(status) === 0` 为已移除，**`status === 1` 与 `status === 2` 均有效**；按 `myUserId` 过滤前先校验其存在于 `entry.userId` 空间；单条上限约 97（软护栏 100）。
- **表态面板点击** → `.MessageOperatePopWindowwrapper` 内 `.PopBodyEmojiQuickReplytoggleButton` 展开全部 214 表情，单元格 `.PopBodyEmojiQuickReplyemojiCell > img.PopBodyEmojiQuickReplyemojiImg`；禁按 DOM 索引二次匹配（“最近使用”改变顺序），须按 `title:<alt>` 或去查询串 URL 匹配并直调 `__reactProps$.onClick(syntheticEventStub)`。
- **右键菜单防关闭** → 挂入 `.MessageOperatePopWindowwrapper > .MessageOperatePopBodycontainer` 的按钮必须在 **window 捕获阶段**对 `pointerdown`/`mousedown`/`click` 执行 `stopPropagation + stopImmediatePropagation`，否则 document 监听先关闭菜单。
- **类型 8 封面兜底** → 严格 `Number(raw.type) === 8` + 纯数字 `itemId`（`/^\d{1,32}$/`），容器 `.MessageItemShareAwemecontainer > .MessageItemShareAwemeawemeContainer`；封面只取 `https:` 的 `cover_url_v2` → `cover_url`，**严禁**用 `content_thumb`；原生已有 `IMG/VIDEO/CANVAS/PICTURE` 或 `backgroundImage: url(...)` 时让位；兜底 `<img>` 须 `pointer-events: none` 且**零点击监听**（不劫持原生弹层）；失败 `(container -> itemId)` 记入 `WeakMap` 防重试风暴。

<template>
  <div class="page">

    <!-- ==================== 1. 标题界面 ==================== -->
    <div v-if="view === 'title'" class="at-title-root">
      <div class="at-title-left">
        <image class="at-title-art" :src="imgTitleArt" :width="472" :height="266"></image>
      </div>
      <div class="at-title-right">
        <image class="at-title-banner" :src="imgTitleBanner" :width="488" :height="112"></image>
        <div class="at-title-menu">
          <!-- 顶部主操作行：未解锁真结局时 2 键，解锁后高亮显示「真结局」3 键 -->
          <div v-if="!trueEndUnlocked" class="at-trow-top">
            <div class="at-tbtn-pri" @click="onStartNew">
              <text class="at-tbtn-pri-t">开始游戏</text>
              <text class="at-tbtn-pri-sub">START</text>
            </div>
            <div :class="hasContinue ? 'at-tbtn-cont' : 'at-tbtn-cont at-tbtn-dim'" @click="onContinue">
              <text :class="hasContinue ? 'at-tbtn-cont-t' : 'at-tbtn-cont-t at-tbtn-t-dim'">继续阅读</text>
              <text class="at-tbtn-cont-sub">{{ continueSub }}</text>
            </div>
          </div>
          <div v-if="trueEndUnlocked" class="at-trow-top">
            <div class="at-tbtn-pri-s" @click="onStartNew">
              <text class="at-tbtn-pri-t">开始游戏</text>
              <text class="at-tbtn-pri-sub">START</text>
            </div>
            <div :class="hasContinue ? 'at-tbtn-cont-s' : 'at-tbtn-cont-s at-tbtn-dim'" @click="onContinue">
              <text :class="hasContinue ? 'at-tbtn-cont-t' : 'at-tbtn-cont-t at-tbtn-t-dim'">继续阅读</text>
              <text class="at-tbtn-cont-sub">{{ continueSub }}</text>
            </div>
            <div class="at-tbtn-true" @click="onStartTrueEnd">
              <text class="at-tbtn-true-t">真结局</text>
              <text class="at-tbtn-true-sub">TRUE END</text>
            </div>
          </div>

          <!-- 次级操作行：5 键 -->
          <div class="at-trow-bot">
            <div class="at-tbtn-sec-q" @click="onOpenChapters">
              <text class="at-tbtn-sec-t">章节选择</text>
            </div>
            <div class="at-tbtn-sec-q" @click="onOpenLoadFromTitle">
              <text class="at-tbtn-sec-t">读取存档</text>
            </div>
            <div class="at-tbtn-sec-q" @click="onOpenConfigFromTitle">
              <text class="at-tbtn-sec-t">系统设置</text>
            </div>
            <div class="at-tbtn-sponsor-q" @click="onOpenSponsorFromTitle">
              <text class="at-tbtn-sponsor-t">赞助作者</text>
            </div>
            <div class="at-tbtn-exit-q" @click="onExitApp">
              <text class="at-tbtn-exit-t">退出游戏</text>
            </div>
          </div>

          <div class="at-tstatus-row">
            <text class="at-tstatus-t">{{ titleStatusText }}</text>
          </div>
        </div>
        <image class="at-wave-img" :src="imgDialogWave" :width="488" :height="20"></image>
      </div>
    </div>

    <!-- ==================== 2. 游玩界面 (左472 KMS + 右488 面板) ==================== -->
    <div v-if="view === 'play'" class="at-play-root">
      <div class="at-kms-stage" @click="onTapStage"></div>
      <div class="at-dlg-panel">
        <!-- 顶部栏 34px -->
        <div class="at-dlg-top">
          <div :class="headerGold ? 'at-sp-bar at-sp-bar-gold' : 'at-sp-bar'"></div>
          <div class="at-sp-box">
            <text :class="headerGold ? 'at-sp-text at-sp-text-gold' : 'at-sp-text'">{{ speakerLabel }}</text>
          </div>
          <div class="at-dlg-spacer"></div>
          <div v-if="modeBadge" class="at-badge">
            <text class="at-badge-t">{{ modeBadge }}</text>
          </div>
          <text class="at-prog-text">{{ progressText }}</text>
        </div>

        <!-- 2A. 常规对白区 192px -->
        <div v-if="playMode === 'text'" class="at-dlg-body" @click="onTapDialogue">
          <div class="at-dlg-lines">
            <text class="at-dlg-line">{{ line0 }}</text>
            <text class="at-dlg-line">{{ line1 }}</text>
            <text class="at-dlg-line">{{ line2 }}</text>
            <text class="at-dlg-line">{{ line3 }}</text>
            <text class="at-dlg-line">{{ line4 }}</text>
          </div>
          <div class="at-dlg-hint-row">
            <text class="at-dlg-hint-l">{{ hintLeftText }}</text>
            <text class="at-dlg-hint-r">{{ hintRightText }}</text>
          </div>
        </div>

        <!-- 2B. 分支选择区 192px (原位呈现在右侧，保留左侧 KMS 画面) -->
        <div v-if="playMode === 'choice'" class="at-choice-body">
          <div v-for="opt in choiceItems" :key="opt.idx" :class="opt.disabled ? 'at-opt-card at-opt-dis' : 'at-opt-card'" @click="onChooseOption(opt.idx)">
            <div :class="opt.disabled ? 'at-opt-bar at-opt-bar-dis' : 'at-opt-bar'"></div>
            <div class="at-opt-text-box">
              <text :class="opt.disabled ? 'at-opt-text at-opt-text-dis' : 'at-opt-text'">{{ opt.label }}</text>
            </div>
            <text v-if="opt.disabled" class="at-opt-lock">未满足</text>
          </div>
        </div>

        <!-- 2C. 影片播放区 (保持干净空白，点击右侧任意处可跳过；播放期间绝不调 render) -->
        <div v-if="playMode === 'movie'" class="at-movie-body" @click="onSkipMovie"></div>

        <!-- 2D. 结局达成区 192px -->
        <div v-if="playMode === 'ending'" class="at-end-body">
          <text class="at-end-title">{{ endingTitle }}</text>
          <text class="at-end-sub">{{ endingSubText }}</text>
          <div class="at-end-btn" @click="onReturnTitle">
            <text class="at-end-btn-t">返回标题</text>
          </div>
        </div>

        <!-- 底部功能栏 40px -->
        <div v-if="playMode !== 'movie'" class="at-dlg-bar">
          <div class="at-fbtn" @click="onOpenSave">
            <text class="at-fbtn-t">存档</text>
          </div>
          <div class="at-fbtn" @click="onOpenLoad">
            <text class="at-fbtn-t">读档</text>
          </div>
          <div class="at-fbtn" @click="onOpenBacklog">
            <text class="at-fbtn-t">履历</text>
          </div>
          <div :class="autoOn ? 'at-fbtn at-fbtn-on' : 'at-fbtn'" @click="onToggleAuto">
            <text :class="autoOn ? 'at-fbtn-t at-fbtn-t-on' : 'at-fbtn-t'">自动</text>
          </div>
          <div :class="skipOn ? 'at-fbtn at-fbtn-on' : 'at-fbtn'" @click="onToggleSkip">
            <text :class="skipOn ? 'at-fbtn-t at-fbtn-t-on' : 'at-fbtn-t'">快进</text>
          </div>
          <div :class="hasVoice ? 'at-fbtn' : 'at-fbtn at-fbtn-dim'" @click="onReplayVoice">
            <text :class="hasVoice ? 'at-fbtn-t' : 'at-fbtn-t at-fbtn-t-dim'">重听</text>
          </div>
          <div class="at-fbtn at-fbtn-menu" @click="onOpenConfig">
            <text class="at-fbtn-t at-fbtn-t-gold">菜单</text>
          </div>
        </div>
        <div v-if="playMode === 'movie'" class="at-dlg-bar-mv">
          <text class="at-dlg-bar-mv-t">影片播放完成后自动继续 · 点击右侧任意处跳过</text>
        </div>
      </div>
    </div>

    <!-- ==================== 3. 章节选择界面 (v-if + hidePlane) ==================== -->
    <div v-if="view === 'chapters'" class="at-modal-root">
      <div class="at-modal-top">
        <div class="at-sp-bar"></div>
        <text class="at-modal-title">章节选择</text>
        <text class="at-modal-sub">{{ chapterSummaryText }}</text>
        <div class="at-dlg-spacer"></div>
        <div class="at-back-btn" @click="onCloseModal">
          <text class="at-back-t">返回</text>
        </div>
      </div>
      <scroller class="at-ch-scroll">
        <div v-for="ch in chapterItems" :key="ch.id" :class="ch.isTrue ? 'at-ch-row at-ch-row-gold' : 'at-ch-row'" @click="onPickChapter(ch.id)">
          <div class="at-ch-num-box">
            <text class="at-ch-num">{{ ch.num }}</text>
          </div>
          <text class="at-ch-id">{{ ch.id }}</text>
          <div class="at-ch-title-box">
            <text :class="ch.isTrue ? 'at-ch-title at-ch-title-gold' : 'at-ch-title'">{{ ch.title }}</text>
          </div>
          <div v-if="ch.tag" :class="ch.tagGold ? 'at-ch-tag at-ch-tag-gold' : 'at-ch-tag'">
            <text :class="ch.tagGold ? 'at-ch-tag-t at-ch-tag-t-gold' : 'at-ch-tag-t'">{{ ch.tag }}</text>
          </div>
          <text class="at-ch-count">{{ ch.countText }}</text>
        </div>
      </scroller>
      <div class="at-modal-foot">
        <text class="at-modal-foot-t">点击任意章节从头开始 · b402/b403 为关键分支判定点（直达保留当前旗标）</text>
      </div>
    </div>

    <!-- ==================== 4. 存/读档界面 (v-if + hidePlane) ==================== -->
    <div v-if="view === 'save' || view === 'load'" class="at-modal-root">
      <div class="at-modal-top">
        <div class="at-sp-bar"></div>
        <text class="at-modal-title">{{ slotModalTitle }}</text>
        <div class="at-dlg-spacer"></div>
        <div v-if="view === 'load' && hasAutoSave" class="at-auto-load-btn" @click="onLoadAuto">
          <text class="at-auto-load-t">{{ autoSaveBtnText }}</text>
        </div>
        <text v-if="toastText" class="at-toast-t">{{ toastText }}</text>
        <div class="at-back-btn" @click="onCloseModal">
          <text class="at-back-t">返回</text>
        </div>
      </div>
      <div class="at-slot-grid">
        <div v-for="slot in slotItems" :key="slot.idx" :class="slot.used ? 'at-slot-card at-slot-used' : 'at-slot-card'" @click="onTapSlot(slot.idx)">
          <div class="at-slot-head">
            <text :class="slot.used ? 'at-slot-name at-slot-name-on' : 'at-slot-name'">{{ slot.label }}</text>
            <text class="at-slot-prog">{{ slot.prog }}</text>
          </div>
          <div class="at-slot-mid">
            <text class="at-slot-excerpt">{{ slot.excerpt }}</text>
          </div>
          <div class="at-slot-foot">
            <text class="at-slot-sp">{{ slot.speaker }}</text>
            <text class="at-slot-time">{{ slot.time }}</text>
          </div>
        </div>
      </div>
      <div class="at-modal-foot">
        <text class="at-modal-foot-t">{{ slotFootText }}</text>
      </div>
    </div>

    <!-- ==================== 5. 对话履历界面 (v-if + hidePlane) ==================== -->
    <div v-if="view === 'backlog'" class="at-modal-root">
      <div class="at-modal-top">
        <div class="at-sp-bar"></div>
        <text class="at-modal-title">对话履历</text>
        <text class="at-modal-sub">{{ backlogCountText }}</text>
        <div class="at-dlg-spacer"></div>
        <div class="at-back-btn" @click="onCloseModal">
          <text class="at-back-t">返回</text>
        </div>
      </div>
      <scroller class="at-log-scroll">
        <div v-if="backlogItems.length === 0" class="at-log-empty">
          <text class="at-log-empty-t">暂无对话记录</text>
        </div>
        <div v-for="item in backlogItems" :key="item.key" class="at-log-card">
          <div class="at-log-head">
            <text :class="item.isSp ? 'at-log-sp at-log-sp-gold' : 'at-log-sp'">{{ item.speaker }}</text>
            <text class="at-log-id">{{ item.idLabel }}</text>
            <div class="at-dlg-spacer"></div>
            <div v-if="item.voice" class="at-log-rep" @click="onReplayLogVoice(item.voice)">
              <text class="at-log-rep-t">重听</text>
            </div>
          </div>
          <text class="at-log-text">{{ item.text }}</text>
        </div>
      </scroller>
    </div>

    <!-- ==================== 6. 系统设置界面 (v-if + hidePlane) ==================== -->
    <div v-if="view === 'config'" class="at-modal-root">
      <div class="at-modal-top">
        <div class="at-sp-bar"></div>
        <text class="at-modal-title">系统设置</text>
        <text class="at-modal-sub">{{ configHintText }}</text>
        <div class="at-dlg-spacer"></div>
        <div class="at-home-btn" @click="onReturnTitle">
          <text class="at-home-t">返回标题</text>
        </div>
        <div class="at-back-btn" @click="onCloseModal">
          <text class="at-back-t">返回</text>
        </div>
      </div>
      <div class="at-cfg-body">
        <div class="at-cfg-row">
          <text class="at-cfg-label">背景音乐 BGM</text>
          <div class="at-cfg-opts">
            <div v-for="opt in bgmOpts" :key="opt.v" :class="opt.on ? 'at-cfg-chip at-cfg-chip-on' : 'at-cfg-chip'" @click="onSetBgmVol(opt.v)">
              <text :class="opt.on ? 'at-cfg-chip-t at-cfg-chip-t-on' : 'at-cfg-chip-t'">{{ opt.t }}</text>
            </div>
          </div>
        </div>
        <div class="at-cfg-row">
          <text class="at-cfg-label">角色语音</text>
          <div class="at-cfg-opts">
            <div v-for="opt in voiceOpts" :key="opt.v" :class="opt.on ? 'at-cfg-chip at-cfg-chip-on' : 'at-cfg-chip'" @click="onSetVoiceVol(opt.v)">
              <text :class="opt.on ? 'at-cfg-chip-t at-cfg-chip-t-on' : 'at-cfg-chip-t'">{{ opt.t }}</text>
            </div>
          </div>
        </div>
        <div class="at-cfg-row">
          <text class="at-cfg-label">环境音效</text>
          <div class="at-cfg-opts">
            <div v-for="opt in seOpts" :key="opt.v" :class="opt.on ? 'at-cfg-chip at-cfg-chip-on' : 'at-cfg-chip'" @click="onSetSeVol(opt.v)">
              <text :class="opt.on ? 'at-cfg-chip-t at-cfg-chip-t-on' : 'at-cfg-chip-t'">{{ opt.t }}</text>
            </div>
          </div>
        </div>
        <div class="at-cfg-row">
          <text class="at-cfg-label">自动播放间隔</text>
          <div class="at-cfg-opts">
            <div v-for="opt in autoOpts" :key="opt.v" :class="opt.on ? 'at-cfg-chip-w at-cfg-chip-on' : 'at-cfg-chip-w'" @click="onSetAutoMs(opt.v)">
              <text :class="opt.on ? 'at-cfg-chip-t at-cfg-chip-t-on' : 'at-cfg-chip-t'">{{ opt.t }}</text>
            </div>
          </div>
        </div>
      </div>
      <div class="at-modal-foot">
        <text class="at-modal-foot-t">ATRI -My Dear Moments-  ·  有道词典笔 X6 Pro 完整版  ·  v1.1.0</text>
      </div>
    </div>

    <!-- ==================== 7. 赞助作者弹窗 (v-if + hidePlane) ==================== -->
    <div v-if="view === 'sponsor'" class="at-modal-root">
      <div class="at-modal-top">
        <div class="at-sp-bar at-sp-bar-gold"></div>
        <text class="at-modal-title">赞助作者</text>
        <text class="at-modal-sub">微信赞赏码</text>
        <div class="at-dlg-spacer"></div>
        <div class="at-back-btn" @click="onCloseModal">
          <text class="at-back-t">返回</text>
        </div>
      </div>
      <div class="at-sponsor-body">
        <div class="at-sponsor-qr-box">
          <image class="at-sponsor-qr" :src="imgSponsorQr" :width="200" :height="200"></image>
        </div>
        <div class="at-sponsor-info">
          <text class="at-sponsor-quote">“你的赞助是我更新的动力”</text>
          <text class="at-sponsor-author">-56 的赞赏码</text>
          <div class="at-sponsor-divider"></div>
          <text class="at-sponsor-tip">请使用微信扫描左侧赞赏码</text>
          <text class="at-sponsor-note">感谢支持，点击右上角返回主界面</text>
        </div>
      </div>
    </div>

  </div>
</template>

<script>
import imgTitleArt from '../../assets/title_art.png';
import imgTitleBanner from '../../assets/title_banner.png';
import imgDialogWave from '../../assets/dialog_wave.png';
import imgSponsorQr from '../../assets/sponsor_qr.png';
import * as native from '../../services/native.js';
import {
  SLOT_COUNT,
  createEmptyState,
  createEmptyGlobal,
  loadSaveState,
  persistSaveState,
  makeSaveRecord,
  loadGlobalState,
  persistGlobalState,
  recordEnding,
  countEndings,
  isTrueEndUnlocked,
} from '../../services/storage.js';
import {
  SHARED_DIR,
  CHAPTERS_DIR,
  FIRST_CHAPTER,
  TRUE_END_CHAPTER,
  TITLE_BGM,
  ScriptRunner,
  clipText,
} from '../../services/engine.js';

const VOL_LEVELS = [0, 25, 50, 75, 100];
const AUTO_LEVELS = [
  { v: 1500, t: '1.5秒' },
  { v: 2500, t: '2.5秒' },
  { v: 4000, t: '4.0秒' },
  { v: 6000, t: '6.0秒' },
];

export default {
  data() {
    return {
      imgTitleArt,
      imgTitleBanner,
      imgDialogWave,
      imgSponsorQr,

      view: 'title',
      prevView: 'title',
      playMode: 'text', // 'text' | 'choice' | 'movie' | 'ending'

      ready: false,
      titleStatusText: '正在初始化引擎…',
      hasContinue: false,
      continueSub: '暂无存档',
      hasAutoSave: false,
      autoSaveBtnText: '自动存档',
      trueEndUnlocked: false,

      // Play state display fields (all strings in data(), zero methods in template)
      speakerLabel: 'ATRI',
      headerGold: false,
      progressText: '0/0',
      modeBadge: '',
      line0: '',
      line1: '',
      line2: '',
      line3: '',
      line4: '',
      hintLeftText: '',
      hintRightText: '点击继续',
      hasVoice: false,
      currentVoice: '',
      autoOn: false,
      skipOn: false,

      // Choice state
      choiceItems: [],

      // Movie state
      movieTitle: '正在播放影片',
      movieSubText: '硬解播放中，点击右侧任意处可跳过',

      // Ending state
      endingTitle: '结局达成',
      endingSubText: '',

      // Chapters modal
      chapterSummaryText: '共 34 章 · 12173 句',
      chapterItems: [],

      // Save/Load/Backlog/Config modal display fields
      slotModalTitle: '保存进度',
      slotFootText: '点击存档槽位覆盖保存 · 自动存档随进度实时更新',
      toastText: '',
      slotItems: [],
      backlogItems: [],
      backlogCountText: '0 条',
      configHintText: '调整立即生效并自动保存',
      bgmOpts: [],
      voiceOpts: [],
      seOpts: [],
      autoOpts: [],
    };
  },

  created() {
    this._runner = new ScriptRunner();
    this._save = createEmptyState();
    this._global = createEmptyGlobal();
    this._backlog = [];
    this._fullText = '';
    this._typedLen = 0;
    this._typing = false;
    this._typeTimer = null;
    this._autoTimer = null;
    this._skipTimer = null;
    this._movieTimer = null;
    this._movieStartedAt = 0;
    this._movieEnding = false;
    this._keepTimer = null;
    this._toastTimer = null;
    this._engineInited = false;
    this._refreshSlotItems();
    this._refreshConfigOpts();
  },

  mounted() {
    this._bootstrap();
  },

  beforeDestroy() {
    this._clearAllTimers();
  },

  methods: {
    onShow() {
      this._startKeepScreenOn();
      if (this._engineInited && this.view === 'play') {
        if (this.playMode === 'movie') {
          const ms = native.movieStatus();
          if (ms && ms.ok && ms.playing) {
            return;
          }
          const curCh = this._runner.chapterId || FIRST_CHAPTER;
          native.init(SHARED_DIR, CHAPTERS_DIR + '/' + curCh);
          native.setVolume(
            this._save.config.bgmVol,
            this._save.config.voiceVol,
            this._save.config.seVol
          );
          this._finishMovie();
          return;
        }
        const curCh = this._runner.chapterId || FIRST_CHAPTER;
        native.init(SHARED_DIR, CHAPTERS_DIR + '/' + curCh);
        native.setVolume(
          this._save.config.bgmVol,
          this._save.config.voiceVol,
          this._save.config.seVol
        );
        if (this.playMode === 'text' && this._runner.currentDialogue) {
          this._runner.jumpToPosition(
            this._runner.currentDialogue.chapterId,
            this._runner.currentDialogue.index,
            this._runner.currentDialogue.id,
            this._runner.flags
          );
        }
      }
    },

    onHide() {
      this._stopAutoAndSkip();
      this._stopTyping(true);
      this._stopMovieTimer();
      this._stopKeepScreenOn();
    },

    onUnload() {
      this._clearAllTimers();
      native.stopEngineSync();
    },

    _startKeepScreenOn() {
      this._stopKeepScreenOn();
      try {
        if (this.$falcon && this.$falcon.brightness && this.$falcon.brightness.keepScreenOn) {
          this.$falcon.brightness.keepScreenOn();
        }
      } catch (e) {}
      this._keepTimer = setInterval(() => {
        try {
          if (this.$falcon && this.$falcon.brightness && this.$falcon.brightness.keepScreenOn) {
            this.$falcon.brightness.keepScreenOn();
          }
        } catch (e) {}
      }, 20000);
    },

    _stopKeepScreenOn() {
      if (this._keepTimer) {
        clearInterval(this._keepTimer);
        this._keepTimer = null;
      }
    },

    _stopMovieTimer() {
      if (this._movieTimer) {
        clearInterval(this._movieTimer);
        this._movieTimer = null;
      }
    },

    _clearAllTimers() {
      this._stopAutoAndSkip();
      this._stopTyping(false);
      this._stopMovieTimer();
      this._stopKeepScreenOn();
      if (this._toastTimer) {
        clearTimeout(this._toastTimer);
        this._toastTimer = null;
      }
    },

    async _bootstrap() {
      this._startKeepScreenOn();
      const mod = await native.loadNative();
      if (!mod) {
        this.titleStatusText = '引擎加载失败：' + (native.getNativeError() || '未找到 libjsapi_atri.so');
        return;
      }

      const initRes = native.init(SHARED_DIR, CHAPTERS_DIR + '/' + FIRST_CHAPTER);
      if (!initRes || !initRes.ok) {
        this.titleStatusText = '引擎初始化失败：' + ((initRes && initRes.error) || 'unknown');
        return;
      }
      this._engineInited = true;

      // Ensure title screen stays free of KMS plane
      native.hidePlane();

      // Load saves, config & persistent global state
      this._save = loadSaveState();
      this._global = loadGlobalState();
      this._runner.setSfRef(this._global.sf, () => {
        persistGlobalState(this._global);
        this._refreshTitleStatus();
      });

      native.setVolume(
        this._save.config.bgmVol,
        this._save.config.voiceVol,
        this._save.config.seVol
      );

      // Load 34-chapter manifest
      const listRes = this._runner.loadChaptersList();
      if (!listRes || !listRes.ok) {
        this.titleStatusText = '章节清单读取失败：' + ((listRes && listRes.error) || 'chapters.json');
        return;
      }

      this._refreshContinueState();
      this._refreshSlotItems();
      this._refreshConfigOpts();
      this._refreshChapterItems();
      this._refreshTitleStatus();

      this.ready = true;

      // Play title BGM (shared/bgm/bgm01.ogg)
      native.playBgm(TITLE_BGM, true, 85);
    },

    _refreshTitleStatus() {
      const chCount = this._runner.chapters.length || 34;
      const totalLines = this._runner.getTotalDialogues() || 12173;
      const endCount = countEndings(this._global);
      this.trueEndUnlocked = isTrueEndUnlocked(this._global);
      let s = '完整版 · 共 ' + chCount + ' 章 · ' + totalLines + ' 句';
      if (endCount > 0) {
        s += ' · 结局 ' + endCount + '/3';
      }
      this.titleStatusText = s;
    },

    _refreshChapterItems() {
      const list = this._runner.chapters || [];
      const items = [];
      for (let i = 0; i < list.length; i++) {
        const c = list[i];
        const num = (i + 1 < 10) ? ('0' + (i + 1)) : ('' + (i + 1));
        let tag = '';
        let tagGold = false;
        let isTrue = false;
        if (c.id === 'b103') {
          tag = '含OP';
        } else if (c.id === 'b407') {
          tag = '含ED';
        } else if (c.id === 'b402') {
          tag = '关键分支';
          tagGold = true;
        } else if (c.id === 'b403') {
          tag = '分支判定';
          tagGold = true;
        } else if (c.hasChoices) {
          tag = '含分支';
          tagGold = true;
        } else if (c.ending === 'happy') {
          tag = 'Happy结局';
          tagGold = true;
        } else if (c.ending === 'bad') {
          tag = 'Bad结局';
        } else if (c.ending === 'true') {
          tag = '真结局';
          tagGold = true;
          isTrue = true;
        }
        items.push({
          id: c.id,
          num,
          title: clipText(c.title || c.id, 18),
          tag,
          tagGold,
          isTrue,
          countText: (c.dialogueCount || 0) + ' 句',
        });
      }
      this.chapterItems = items;
      const total = this._runner.getTotalDialogues() || 12173;
      this.chapterSummaryText = '共 ' + list.length + ' 章 · ' + total + ' 句';
    },

    _refreshContinueState() {
      let best = this._save.auto;
      if (!best) {
        for (let i = 0; i < SLOT_COUNT; i++) {
          if (this._save.slots[i]) {
            best = this._save.slots[i];
            break;
          }
        }
      }
      if (best) {
        this.hasContinue = true;
        const chName = best.chapterId || 'b999';
        const prog = best.totalLines ? (best.dialogueId + '/' + best.totalLines) : ('#' + best.dialogueId);
        this.continueSub = chName + ' · ' + prog;
      } else {
        this.hasContinue = false;
        this.continueSub = '暂无存档';
      }
      if (this._save.auto) {
        this.hasAutoSave = true;
        const a = this._save.auto;
        this.autoSaveBtnText = '自动 ' + (a.chapterId || 'b999') + ' ' + a.dialogueId + '/' + (a.totalLines || 0);
      } else {
        this.hasAutoSave = false;
        this.autoSaveBtnText = '自动存档';
      }
    },

    _refreshSlotItems() {
      const items = [];
      for (let i = 0; i < SLOT_COUNT; i++) {
        const s = this._save.slots[i];
        const num = i < 9 ? '0' + (i + 1) : '' + (i + 1);
        if (s) {
          const prog = s.chapterId + ' ' + s.dialogueId + '/' + (s.totalLines || 0);
          items.push({
            idx: i,
            used: true,
            label: '存档 ' + num,
            prog: clipText(prog, 18),
            excerpt: clipText(s.snippet || '', 26),
            speaker: clipText((s.speaker || '旁白') + ' · ' + (s.chapterTitle || ''), 16),
            time: s.time || '',
          });
        } else {
          items.push({
            idx: i,
            used: false,
            label: '存档 ' + num,
            prog: '空',
            excerpt: '暂无存档记录',
            speaker: '—',
            time: '',
          });
        }
      }
      this.slotItems = items;
    },

    _refreshConfigOpts() {
      const cfg = this._save.config;
      this.bgmOpts = VOL_LEVELS.map((v) => ({ v, t: v + '%', on: cfg.bgmVol === v }));
      this.voiceOpts = VOL_LEVELS.map((v) => ({ v, t: v + '%', on: cfg.voiceVol === v }));
      this.seOpts = VOL_LEVELS.map((v) => ({ v, t: v + '%', on: cfg.seVol === v }));
      this.autoOpts = AUTO_LEVELS.map((o) => ({ v: o.v, t: o.t, on: cfg.autoMs === o.v }));
    },

    _refreshBacklogItems() {
      const list = [];
      for (let i = this._backlog.length - 1; i >= 0; i--) {
        const b = this._backlog[i];
        list.push({
          key: i + '_' + (b.chapterId || '') + '_' + b.id,
          id: b.id,
          idLabel: b.isChoice ? '分支选择' : ((b.chapterId || '') + ' #' + b.id),
          speaker: b.speaker || '旁白',
          isSp: !!b.speaker,
          text: b.text,
          voice: b.voice || '',
        });
      }
      this.backlogItems = list;
      this.backlogCountText = '最近 ' + list.length + ' 条';
    },

    _showToast(msg) {
      this.toastText = msg;
      if (this._toastTimer) clearTimeout(this._toastTimer);
      this._toastTimer = setTimeout(() => {
        this.toastText = '';
      }, 1800);
    },

    _setLinesFromStr(str) {
      const arr = String(str || '').split('\n');
      this.line0 = arr[0] || '';
      this.line1 = arr[1] || '';
      this.line2 = arr[2] || '';
      this.line3 = arr[3] || '';
      this.line4 = arr[4] || '';
    },

    _stopTyping(showFull) {
      if (this._typeTimer) {
        clearInterval(this._typeTimer);
        this._typeTimer = null;
      }
      this._typing = false;
      if (showFull && this._fullText) {
        this._typedLen = this._fullText.length;
        this._setLinesFromStr(this._fullText);
        this.hintRightText = this._runner.chapterEnded ? '本章完' : '点击继续';
      }
    },

    _stopAutoAndSkip() {
      this.autoOn = false;
      this.skipOn = false;
      this.modeBadge = '';
      if (this._autoTimer) {
        clearTimeout(this._autoTimer);
        this._autoTimer = null;
      }
      if (this._skipTimer) {
        clearInterval(this._skipTimer);
        this._skipTimer = null;
      }
      if (this._waitTimer) {
        clearTimeout(this._waitTimer);
        this._waitTimer = null;
      }
    },

    _scheduleAutoIfNeeded() {
      if (this._autoTimer) {
        clearTimeout(this._autoTimer);
        this._autoTimer = null;
      }
      if (!this.autoOn || this.view !== 'play' || this.playMode !== 'text' || this._runner.chapterEnded) return;
      const delay = this._save.config.autoMs || 2500;
      this._autoTimer = setTimeout(() => {
        if (this.autoOn && this.view === 'play' && this.playMode === 'text' && !this._typing) {
          this._advanceOne();
        }
      }, delay);
    },

    _pushBacklog(entry) {
      this._backlog.push(entry);
      if (this._backlog.length > 60) {
        this._backlog.shift();
      }
    },

    _handleStepResult(res, instant) {
      if (!res || !res.ok) {
        this._stopAutoAndSkip();
        this.playMode = 'text';
        this.headerGold = false;
        this.speakerLabel = '引擎提示';
        this._setLinesFromStr('剧本加载失败：' + ((res && res.error) || 'unknown'));
        this.hintLeftText = '';
        this.hintRightText = '请返回标题';
        return;
      }

      if (res.type === 'wait') {
        this._stopTyping(false);
        this.playMode = 'text';
        this.headerGold = false;
        this.speakerLabel = clipText(this._runner.meta.title || this._runner.chapterId, 12);
        this.progressText = this._runner.chapterId;
        this._setLinesFromStr('');
        this.hintLeftText = '';
        this.hintRightText = '演出中 · 点击跳过';
        if (this._waitTimer) {
          clearTimeout(this._waitTimer);
          this._waitTimer = null;
        }
        const waitMs = Math.max(400, Math.min(3000, Number(res.ms) || 1500));
        this._waitTimer = setTimeout(() => {
          this._waitTimer = null;
          if (this.view === 'play' && this.playMode === 'text') {
            this._advanceOne();
          }
        }, waitMs);
        return;
      }

      if (res.type === 'choice') {
        this._stopAutoAndSkip();
        this._stopTyping(false);
        this.playMode = 'choice';
        this.headerGold = true;
        this.speakerLabel = '请选择';
        this.progressText = clipText(this._runner.meta.title || this._runner.chapterId, 12);
        this.hasVoice = false;
        const opts = Array.isArray(res.options) ? res.options : [];
        this.choiceItems = opts.map((o, i) => ({
          idx: i,
          label: clipText(o.text || '', 22),
          disabled: !!o.disabled,
          raw: o,
        }));
        return;
      }

      if (res.type === 'movie') {
        this._stopAutoAndSkip();
        this._stopTyping(false);
        this._startMovie(res.file, res.id);
        return;
      }

      if (res.type === 'ending' || res.ended) {
        this._stopAutoAndSkip();
        this._stopTyping(false);
        this._showEndingScreen(res.ending || '');
        return;
      }

      if (res.dialogue) {
        this.playMode = 'text';
        this._presentDialogue(res.dialogue, !!instant);
      }
    },

    _presentDialogue(node, instant) {
      if (!node) return;
      const hasSp = !!node.speaker;
      this.headerGold = hasSp;
      this.speakerLabel = hasSp ? clipText(node.speaker, 12) : clipText(node.chapterTitle || node.chapterId, 12);
      this.progressText = node.chapterId + ' ' + node.id + '/' + (node.total || 0);
      this.hasVoice = !!node.voice;
      this.currentVoice = node.voice || '';
      this.hintLeftText = node.voice ? '含语音' : '';

      const last = this._backlog.length > 0 ? this._backlog[this._backlog.length - 1] : null;
      if (!last || last.isChoice || last.chapterId !== node.chapterId || last.index !== node.index) {
        this._pushBacklog({
          chapterId: node.chapterId,
          index: node.index,
          id: node.id,
          speaker: node.speaker || '',
          text: node.cleanText.replace(/\n/g, ' '),
          voice: node.voice || '',
          isChoice: false,
        });
      }

      this._save.auto = makeSaveRecord(
        node,
        node.chapterId,
        node.chapterTitle,
        node.total,
        this._runner.flags
      );
      if (node.id === 1 || node.id % 5 === 0) {
        persistSaveState(this._save);
      }
      this._refreshContinueState();

      this._fullText = node.wrapped || node.cleanText || '';
      this._stopTyping(false);

      if (instant || this.skipOn) {
        this._typedLen = this._fullText.length;
        this._setLinesFromStr(this._fullText);
        this.hintRightText = '点击继续';
        this._scheduleAutoIfNeeded();
        return;
      }

      this._typedLen = 0;
      this._typing = true;
      this.hintRightText = '';
      this._setLinesFromStr('');
      const stepMs = this._save.config.textSpeed || 28;
      this._typeTimer = setInterval(() => {
        this._typedLen += 2;
        if (this._typedLen >= this._fullText.length) {
          this._stopTyping(true);
          this._scheduleAutoIfNeeded();
        } else {
          this._setLinesFromStr(this._fullText.slice(0, this._typedLen));
        }
      }, stepMs);
    },

    _startMovie(file, movieId) {
      this._stopMovieTimer();
      this._movieEnding = false;
      this.playMode = 'movie';
      this.headerGold = false;
      this.speakerLabel = '';
      this.progressText = '';
      this.hasVoice = false;
      this.movieTitle = '';
      this.movieSubText = '';

      const playRes = native.playMovie(file);
      if (!playRes || !playRes.ok) {
        this.movieSubText = '影片启动失败，正在继续剧情…';
        setTimeout(() => {
          this._finishMovie();
        }, 600);
        return;
      }

      this._movieStartedAt = Date.now();
      this._movieTimer = setInterval(() => {
        if (this.playMode !== 'movie' || this._movieEnding) {
          this._stopMovieTimer();
          return;
        }
        const st = native.movieStatus();
        const elapsed = Date.now() - this._movieStartedAt;
        if (elapsed > 800 && st && st.ok && !st.playing) {
          this._finishMovie();
        }
      }, 500);
    },

    _finishMovie() {
      if (this._movieEnding) return;
      this._movieEnding = true;
      this._stopMovieTimer();
      native.stopMovie();
      this.playMode = 'text';
      this.movieSubText = '';
      this._advanceOne();
    },

    _showEndingScreen(endingKey) {
      native.hidePlane();
      native.stopVoice();
      native.stopSe('');
      const key = String(endingKey || '').toLowerCase();
      if (key) {
        recordEnding(this._global, key);
        this._refreshTitleStatus();
      }
      this.playMode = 'ending';
      this.headerGold = true;
      this.speakerLabel = '结局达成';
      this.progressText = 'END';
      this.hasVoice = false;

      if (key === 'happy') {
        this.endingTitle = 'Happy Ending 达成';
        this.endingSubText = '标题画面已解锁「真结局 (TRUE END)」入口，可直达 b701。';
      } else if (key === 'bad') {
        this.endingTitle = 'Bad Ending 达成';
        this.endingSubText = '或许在某个选择上，夏生可以做出不同的决定。';
      } else if (key === 'true') {
        this.endingTitle = 'True Ending 达成';
        this.endingSubText = '感谢游玩 ATRI -My Dear Moments- 完整版。';
      } else {
        this.endingTitle = '本篇阅读完成';
        this.endingSubText = '点击下方按钮返回标题画面。';
      }
    },

    _enterPlayNew() {
      if (!this.ready) return;
      this._stopAutoAndSkip();
      this._stopMovieTimer();
      this._backlog = [];
      this.view = 'play';
      this.playMode = 'text';
      const res = this._runner.startNew();
      this._handleStepResult(res, false);
    },

    _enterPlayChapter(chapterId) {
      if (!this.ready) return;
      this._stopAutoAndSkip();
      this._stopMovieTimer();
      this._backlog = [];
      this.view = 'play';
      this.playMode = 'text';
      const res = this._runner.startChapter(chapterId, '*start', false);
      this._handleStepResult(res, false);
    },

    _enterPlayFromSave(rec) {
      if (!this.ready || !rec) return;
      this._stopAutoAndSkip();
      this._stopMovieTimer();
      this.view = 'play';
      this.playMode = 'text';
      const res = this._runner.jumpToPosition(
        rec.chapterId || FIRST_CHAPTER,
        typeof rec.index === 'number' ? rec.index : -1,
        rec.dialogueId,
        rec.flags
      );
      this._handleStepResult(res, true);
    },

    _advanceOne() {
      if (!this.ready || this.view !== 'play') return;
      const res = this._runner.stepNext();
      this._handleStepResult(res, false);
    },

    // ---- Title actions ----
    onStartNew() {
      this._enterPlayNew();
    },

    onStartTrueEnd() {
      this._enterPlayChapter(TRUE_END_CHAPTER);
    },

    onContinue() {
      if (!this.ready || !this.hasContinue) return;
      let target = this._save.auto;
      if (!target) {
        for (let i = 0; i < SLOT_COUNT; i++) {
          if (this._save.slots[i]) {
            target = this._save.slots[i];
            break;
          }
        }
      }
      if (target) {
        this._enterPlayFromSave(target);
      }
    },

    onOpenChapters() {
      if (!this.ready) return;
      this.prevView = 'title';
      native.hidePlane();
      this._refreshChapterItems();
      this.view = 'chapters';
    },

    onPickChapter(chapterId) {
      this._enterPlayChapter(chapterId);
    },

    onOpenLoadFromTitle() {
      if (!this.ready) return;
      this.prevView = 'title';
      native.hidePlane();
      this._refreshContinueState();
      this._refreshSlotItems();
      this.slotModalTitle = '读取存档';
      this.slotFootText = '选择存档槽位恢复对应章节、剧情、旗标、画面与音乐';
      this.toastText = '';
      this.view = 'load';
    },

    onOpenConfigFromTitle() {
      this.prevView = 'title';
      native.hidePlane();
      this._refreshConfigOpts();
      this.view = 'config';
    },

    onOpenSponsorFromTitle() {
      this.prevView = 'title';
      native.hidePlane();
      this.view = 'sponsor';
    },

    onExitApp() {
      this._clearAllTimers();
      native.stopEngineSync();
      try {
        if (typeof $falcon !== 'undefined' && $falcon.closeApp) {
          $falcon.closeApp();
        }
      } catch (e) {}
    },

    // ---- Play actions ----
    onTapStage() {
      if (this.playMode === 'text') {
        this.onTapDialogue();
      }
    },

    onTapDialogue() {
      if (this.view !== 'play' || this.playMode !== 'text') return;
      if (this._waitTimer) {
        clearTimeout(this._waitTimer);
        this._waitTimer = null;
        this._advanceOne();
        return;
      }
      if (this.skipOn) {
        this._stopAutoAndSkip();
        return;
      }
      if (this._typing) {
        this._stopTyping(true);
        this._scheduleAutoIfNeeded();
        return;
      }
      if (this._runner.chapterEnded) {
        this.onReturnTitle();
        return;
      }
      this._advanceOne();
    },

    onChooseOption(idx) {
      if (this.playMode !== 'choice') return;
      const item = this.choiceItems[idx];
      if (!item || item.disabled || !item.raw) return;

      this._pushBacklog({
        chapterId: this._runner.chapterId,
        index: -1,
        id: 0,
        speaker: '选择',
        text: item.raw.text || item.label,
        voice: '',
        isChoice: true,
      });

      this.playMode = 'text';
      const res = this._runner.chooseOption(item.raw);
      persistSaveState(this._save);
      this._handleStepResult(res, false);
    },

    onSkipMovie() {
      if (this.playMode !== 'movie') return;
      this._finishMovie();
    },

    onOpenSave() {
      if (this.playMode === 'movie') return;
      this._stopAutoAndSkip();
      this._stopTyping(true);
      this.prevView = 'play';
      native.hidePlane();
      this._refreshSlotItems();
      this.slotModalTitle = '保存进度';
      this.slotFootText = '点击任意槽位保存当前章节、进度与旗标';
      this.toastText = '';
      this.view = 'save';
    },

    onOpenLoad() {
      if (this.playMode === 'movie') return;
      this._stopAutoAndSkip();
      this._stopTyping(true);
      this.prevView = 'play';
      native.hidePlane();
      this._refreshContinueState();
      this._refreshSlotItems();
      this.slotModalTitle = '读取存档';
      this.slotFootText = '选择存档槽位恢复对应章节、剧情、旗标、画面与音乐';
      this.toastText = '';
      this.view = 'load';
    },

    onOpenBacklog() {
      if (this.playMode === 'movie') return;
      this._stopAutoAndSkip();
      this._stopTyping(true);
      this.prevView = 'play';
      native.hidePlane();
      this._refreshBacklogItems();
      this.view = 'backlog';
    },

    onOpenConfig() {
      if (this.playMode === 'movie') return;
      this._stopAutoAndSkip();
      this._stopTyping(true);
      this.prevView = 'play';
      native.hidePlane();
      this._refreshConfigOpts();
      this.view = 'config';
    },

    onToggleAuto() {
      if (this.playMode !== 'text') return;
      if (this.autoOn) {
        this._stopAutoAndSkip();
        return;
      }
      this._stopAutoAndSkip();
      this.autoOn = true;
      this.modeBadge = 'AUTO';
      if (!this._typing) {
        this._scheduleAutoIfNeeded();
      }
    },

    onToggleSkip() {
      if (this.playMode !== 'text') return;
      if (this.skipOn) {
        this._stopAutoAndSkip();
        return;
      }
      this._stopAutoAndSkip();
      this.skipOn = true;
      this.modeBadge = 'SKIP';
      this._skipTimer = setInterval(() => {
        if (!this.skipOn || this.view !== 'play' || this.playMode !== 'text' || this._runner.chapterEnded) {
          this._stopAutoAndSkip();
          return;
        }
        this._advanceOne();
      }, 150);
    },

    onReplayVoice() {
      if (!this.currentVoice) return;
      native.playVoice(this.currentVoice);
    },

    // ---- Modal actions ----
    onCloseModal() {
      if (this.prevView === 'play') {
        this.view = 'play';
        if (this.playMode !== 'ending') {
          this._runner.resumeVisual();
        }
      } else {
        this.view = 'title';
        native.hidePlane();
      }
    },

    onReturnTitle() {
      this._stopAutoAndSkip();
      this._stopTyping(false);
      this._stopMovieTimer();
      native.stopMovie();
      if (this._runner.currentDialogue) {
        persistSaveState(this._save);
      }
      native.stopVoice();
      native.stopSe('');
      native.hidePlane();
      if (this._engineInited) {
        native.playBgm(TITLE_BGM, true, 85);
      }
      this.playMode = 'text';
      this._refreshContinueState();
      this._refreshTitleStatus();
      this.view = 'title';
    },

    onTapSlot(idx) {
      if (this.view === 'save') {
        if (!this._runner.currentDialogue) {
          this._showToast('当前位置无法存档');
          return;
        }
        const rec = makeSaveRecord(
          this._runner.currentDialogue,
          this._runner.chapterId,
          this._runner.meta.title,
          this._runner.meta.dialogueCount,
          this._runner.flags
        );
        this._save.slots[idx] = rec;
        const wr = persistSaveState(this._save);
        this._refreshSlotItems();
        this._refreshContinueState();
        this._showToast(wr && wr.ok ? ('已保存至 存档 0' + (idx + 1)) : '保存失败');
      } else if (this.view === 'load') {
        const s = this._save.slots[idx];
        if (!s) {
          this._showToast('该槽位为空');
          return;
        }
        this._enterPlayFromSave(s);
      }
    },

    onLoadAuto() {
      if (!this._save.auto) return;
      this._enterPlayFromSave(this._save.auto);
    },

    onReplayLogVoice(voiceFile) {
      if (!voiceFile) return;
      native.playVoice(voiceFile);
    },

    onSetBgmVol(v) {
      this._save.config.bgmVol = v;
      native.setVolume(v, this._save.config.voiceVol, this._save.config.seVol);
      persistSaveState(this._save);
      this._refreshConfigOpts();
    },

    onSetVoiceVol(v) {
      this._save.config.voiceVol = v;
      native.setVolume(this._save.config.bgmVol, v, this._save.config.seVol);
      persistSaveState(this._save);
      this._refreshConfigOpts();
    },

    onSetSeVol(v) {
      this._save.config.seVol = v;
      native.setVolume(this._save.config.bgmVol, this._save.config.voiceVol, v);
      persistSaveState(this._save);
      this._refreshConfigOpts();
    },

    onSetAutoMs(v) {
      this._save.config.autoMs = v;
      persistSaveState(this._save);
      this._refreshConfigOpts();
    },
  },
};
</script>

<style lang="less" scoped>
@import "base.less";

/* ---------------- 标题界面 ---------------- */
.at-title-root {
  width: 960px;
  height: 266px;
  flex-direction: row;
  background-color: @atri-bg-deep;
}

.at-title-left {
  width: 472px;
  height: 266px;
  flex-grow: 0;
  flex-shrink: 0;
  background-color: @atri-bg-deep;
}

.at-title-art {
  width: 472px;
  height: 266px;
}

.at-title-right {
  width: 488px;
  height: 266px;
  flex-grow: 0;
  flex-shrink: 0;
  flex-direction: column;
  background-color: @atri-bg-deep;
}

.at-title-banner {
  width: 488px;
  height: 112px;
  flex-grow: 0;
  flex-shrink: 0;
}

.at-title-menu {
  width: 488px;
  height: 134px;
  flex-grow: 0;
  flex-shrink: 0;
  flex-direction: column;
  padding-left: 28px;
  padding-right: 28px;
  padding-top: 4px;
}

.at-trow-top {
  width: 432px;
  height: 46px;
  flex-direction: row;
  justify-content: space-between;
  margin-bottom: 8px;
}

.at-tbtn-pri {
  width: 210px;
  height: 46px;
  border-radius: 8px;
  background-color: #1A5C88;
  border-width: 1px;
  border-color: @atri-cyan-bright;
  flex-direction: column;
  justify-content: center;
  align-items: center;
}

.at-tbtn-pri:active {
  opacity: 0.78;
}

.at-tbtn-pri-s {
  width: 130px;
  height: 46px;
  border-radius: 8px;
  background-color: #1A5C88;
  border-width: 1px;
  border-color: @atri-cyan-bright;
  flex-direction: column;
  justify-content: center;
  align-items: center;
}

.at-tbtn-pri-s:active {
  opacity: 0.78;
}

.at-tbtn-pri-t {
  font-size: 16px;
  line-height: 20px;
  font-weight: 600;
  color: @atri-text;
  text-align: center;
}

.at-tbtn-pri-sub {
  font-size: 10px;
  line-height: 13px;
  color: @atri-cyan-bright;
  text-align: center;
}

.at-tbtn-cont {
  width: 210px;
  height: 46px;
  border-radius: 8px;
  background-color: @atri-bg-panel;
  border-width: 1px;
  border-color: @atri-gold;
  flex-direction: column;
  justify-content: center;
  align-items: center;
}

.at-tbtn-cont:active {
  opacity: 0.78;
}

.at-tbtn-cont-s {
  width: 130px;
  height: 46px;
  border-radius: 8px;
  background-color: @atri-bg-panel;
  border-width: 1px;
  border-color: @atri-gold;
  flex-direction: column;
  justify-content: center;
  align-items: center;
}

.at-tbtn-cont-s:active {
  opacity: 0.78;
}

.at-tbtn-cont-t {
  font-size: 16px;
  line-height: 20px;
  font-weight: 600;
  color: @atri-gold;
  text-align: center;
}

.at-tbtn-cont-sub {
  font-size: 10px;
  line-height: 13px;
  color: @atri-text-sub;
  text-align: center;
}

.at-tbtn-true {
  width: 156px;
  height: 46px;
  border-radius: 8px;
  background-color: #3E2E14;
  border-width: 1px;
  border-color: @atri-gold;
  flex-direction: column;
  justify-content: center;
  align-items: center;
}

.at-tbtn-true:active {
  opacity: 0.78;
}

.at-tbtn-true-t {
  font-size: 16px;
  line-height: 20px;
  font-weight: 600;
  color: @atri-gold;
  text-align: center;
}

.at-tbtn-true-sub {
  font-size: 10px;
  line-height: 13px;
  color: #FFE4A3;
  text-align: center;
}

.at-tbtn-dim {
  border-color: rgba(140, 228, 255, 0.22);
  background-color: #0D2238;
}

.at-tbtn-t-dim {
  color: @atri-text-dim;
}

.at-trow-bot {
  width: 432px;
  height: 38px;
  flex-direction: row;
  justify-content: space-between;
  margin-bottom: 8px;
}

.at-tbtn-sec-q {
  width: 82px;
  height: 38px;
  border-radius: 8px;
  background-color: @atri-bg-card;
  border-width: 1px;
  border-color: @atri-cyan-border;
  flex-direction: row;
  justify-content: center;
  align-items: center;
}

.at-tbtn-sec-q:active {
  opacity: 0.75;
}

.at-tbtn-sec-t {
  font-size: 13px;
  line-height: 18px;
  color: @atri-text;
  text-align: center;
}

.at-tbtn-sponsor-q {
  width: 82px;
  height: 38px;
  border-radius: 8px;
  background-color: #2B2418;
  border-width: 1px;
  border-color: rgba(242, 201, 125, 0.72);
  flex-direction: row;
  justify-content: center;
  align-items: center;
}

.at-tbtn-sponsor-q:active {
  opacity: 0.75;
}

.at-tbtn-sponsor-t {
  font-size: 13px;
  line-height: 18px;
  color: @atri-gold;
  text-align: center;
}

.at-tbtn-exit-q {
  width: 82px;
  height: 38px;
  border-radius: 8px;
  background-color: #10243A;
  border-width: 1px;
  border-color: rgba(140, 228, 255, 0.22);
  flex-direction: row;
  justify-content: center;
  align-items: center;
}

.at-tbtn-exit-q:active {
  opacity: 0.75;
}

.at-tbtn-exit-t {
  font-size: 13px;
  line-height: 18px;
  color: @atri-text-sub;
  text-align: center;
}

.at-tstatus-row {
  width: 432px;
  height: 22px;
  flex-direction: row;
  justify-content: center;
  align-items: center;
  overflow: hidden;
}

.at-tstatus-t {
  font-size: 12px;
  line-height: 18px;
  color: @atri-text-dim;
  text-align: center;
}

.at-wave-img {
  width: 488px;
  height: 20px;
  flex-grow: 0;
  flex-shrink: 0;
}

/* ---------------- 游玩界面 ---------------- */
.at-play-root {
  width: 960px;
  height: 266px;
  flex-direction: row;
  background-color: #000000;
}

.at-kms-stage {
  width: 472px;
  height: 266px;
  flex-grow: 0;
  flex-shrink: 0;
  background-color: #000000;
}

.at-dlg-panel {
  width: 488px;
  height: 266px;
  flex-grow: 0;
  flex-shrink: 0;
  flex-direction: column;
  background-color: #0A1D33;
  border-left-width: 1px;
  border-left-color: @atri-cyan-border;
}

.at-dlg-top {
  width: 487px;
  height: 34px;
  flex-grow: 0;
  flex-shrink: 0;
  flex-direction: row;
  align-items: center;
  padding-left: 12px;
  padding-right: 14px;
  background-color: #0F2E4B;
  border-bottom-width: 1px;
  border-bottom-color: rgba(86, 197, 234, 0.36);
}

.at-sp-bar {
  width: 4px;
  height: 18px;
  border-radius: 2px;
  background-color: @atri-cyan;
  margin-right: 8px;
  flex-grow: 0;
  flex-shrink: 0;
}

.at-sp-bar-gold {
  background-color: @atri-gold;
}

.at-sp-box {
  height: 24px;
  flex-direction: row;
  align-items: center;
  overflow: hidden;
}

.at-sp-text {
  font-size: 15px;
  line-height: 22px;
  font-weight: 600;
  color: @atri-cyan-bright;
}

.at-sp-text-gold {
  color: @atri-gold;
}

.at-dlg-spacer {
  flex-grow: 1;
  flex-shrink: 1;
  flex-basis: 0%;
}

.at-badge {
  height: 18px;
  padding-left: 6px;
  padding-right: 6px;
  margin-right: 8px;
  border-radius: 4px;
  background-color: @atri-gold-soft;
  border-width: 1px;
  border-color: @atri-gold;
  flex-direction: row;
  align-items: center;
  justify-content: center;
}

.at-badge-t {
  font-size: 10px;
  line-height: 14px;
  font-weight: 600;
  color: @atri-gold;
}

.at-prog-text {
  font-size: 11px;
  line-height: 18px;
  color: @atri-text-sub;
}

.at-dlg-body {
  width: 487px;
  height: 192px;
  flex-grow: 0;
  flex-shrink: 0;
  flex-direction: column;
  padding-left: 18px;
  padding-right: 18px;
  padding-top: 14px;
  padding-bottom: 10px;
  background-color: #0B2138;
}

.at-dlg-lines {
  width: 451px;
  height: 140px;
  flex-direction: column;
  overflow: hidden;
}

.at-dlg-line {
  width: 451px;
  height: 28px;
  font-size: 17px;
  line-height: 28px;
  color: @atri-text;
}

.at-dlg-hint-row {
  width: 451px;
  height: 20px;
  margin-top: 8px;
  flex-direction: row;
  justify-content: space-between;
  align-items: center;
}

.at-dlg-hint-l {
  font-size: 11px;
  line-height: 16px;
  color: @atri-cyan;
}

.at-dlg-hint-r {
  font-size: 11px;
  line-height: 16px;
  color: @atri-gold;
}

/* ---------------- 分支选择区 ---------------- */
.at-choice-body {
  width: 487px;
  height: 192px;
  flex-grow: 0;
  flex-shrink: 0;
  flex-direction: column;
  justify-content: center;
  align-items: center;
  padding-left: 22px;
  padding-right: 22px;
  background-color: #0B2138;
}

.at-opt-card {
  width: 443px;
  height: 46px;
  margin-bottom: 10px;
  padding-left: 14px;
  padding-right: 14px;
  border-radius: 8px;
  background-color: #133558;
  border-width: 1px;
  border-color: @atri-cyan-bright;
  flex-direction: row;
  align-items: center;
}

.at-opt-card:active {
  opacity: 0.78;
}

.at-opt-dis {
  background-color: #0D1E30;
  border-color: rgba(140, 228, 255, 0.16);
}

.at-opt-dis:active {
  opacity: 1;
}

.at-opt-bar {
  width: 4px;
  height: 22px;
  border-radius: 2px;
  background-color: @atri-gold;
  margin-right: 12px;
  flex-grow: 0;
  flex-shrink: 0;
}

.at-opt-bar-dis {
  background-color: rgba(140, 228, 255, 0.22);
}

.at-opt-text-box {
  height: 24px;
  overflow: hidden;
  flex-grow: 1;
  flex-shrink: 1;
  flex-basis: 0%;
  flex-direction: row;
  align-items: center;
}

.at-opt-text {
  font-size: 16px;
  line-height: 22px;
  font-weight: 600;
  color: @atri-text;
}

.at-opt-text-dis {
  color: #6986A0;
}

.at-opt-lock {
  font-size: 11px;
  line-height: 16px;
  color: #6986A0;
  margin-left: 8px;
}

/* ---------------- 影片播放区 ---------------- */
.at-movie-body {
  width: 487px;
  height: 192px;
  flex-grow: 0;
  flex-shrink: 0;
  flex-direction: column;
  justify-content: center;
  align-items: center;
  padding-left: 24px;
  padding-right: 24px;
  background-color: #091B30;
}

.at-mv-title {
  font-size: 18px;
  line-height: 26px;
  font-weight: 600;
  color: @atri-gold;
  text-align: center;
  margin-bottom: 6px;
}

.at-mv-sub {
  font-size: 12px;
  line-height: 18px;
  color: @atri-text-sub;
  text-align: center;
  margin-bottom: 18px;
}

.at-mv-skip {
  width: 220px;
  height: 48px;
  border-radius: 10px;
  background-color: #1A5C88;
  border-width: 1px;
  border-color: @atri-cyan-bright;
  flex-direction: row;
  justify-content: center;
  align-items: center;
}

.at-mv-skip:active {
  opacity: 0.76;
}

.at-mv-skip-t {
  font-size: 16px;
  line-height: 22px;
  font-weight: 600;
  color: @atri-text;
  text-align: center;
}

/* ---------------- 结局达成区 ---------------- */
.at-end-body {
  width: 487px;
  height: 192px;
  flex-grow: 0;
  flex-shrink: 0;
  flex-direction: column;
  justify-content: center;
  align-items: center;
  padding-left: 28px;
  padding-right: 28px;
  background-color: #0B2138;
}

.at-end-title {
  font-size: 19px;
  line-height: 26px;
  font-weight: 600;
  color: @atri-gold;
  text-align: center;
  margin-bottom: 10px;
}

.at-end-sub {
  font-size: 13px;
  line-height: 20px;
  color: @atri-text;
  text-align: center;
  margin-bottom: 18px;
}

.at-end-btn {
  width: 200px;
  height: 42px;
  border-radius: 8px;
  background-color: #3E2E14;
  border-width: 1px;
  border-color: @atri-gold;
  flex-direction: row;
  justify-content: center;
  align-items: center;
}

.at-end-btn:active {
  opacity: 0.78;
}

.at-end-btn-t {
  font-size: 15px;
  line-height: 20px;
  font-weight: 600;
  color: @atri-gold;
  text-align: center;
}

/* ---------------- 底部功能栏 ---------------- */
.at-dlg-bar {
  width: 487px;
  height: 40px;
  flex-grow: 0;
  flex-shrink: 0;
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  padding-left: 8px;
  padding-right: 8px;
  background-color: #0E2944;
  border-top-width: 1px;
  border-top-color: rgba(86, 197, 234, 0.34);
}

.at-dlg-bar-mv {
  width: 487px;
  height: 40px;
  flex-grow: 0;
  flex-shrink: 0;
  flex-direction: row;
  align-items: center;
  justify-content: center;
  background-color: #0E2944;
  border-top-width: 1px;
  border-top-color: rgba(86, 197, 234, 0.34);
}

.at-dlg-bar-mv-t {
  font-size: 11px;
  line-height: 16px;
  color: @atri-text-dim;
  text-align: center;
}

.at-fbtn {
  width: 63px;
  height: 28px;
  border-radius: 6px;
  background-color: @atri-bg-card;
  border-width: 1px;
  border-color: rgba(140, 228, 255, 0.28);
  flex-direction: row;
  justify-content: center;
  align-items: center;
}

.at-fbtn:active {
  opacity: 0.72;
}

.at-fbtn-on {
  background-color: #1A5C88;
  border-color: @atri-gold;
}

.at-fbtn-menu {
  background-color: #13314E;
  border-color: rgba(242, 201, 125, 0.52);
}

.at-fbtn-dim {
  background-color: #0C2034;
  border-color: rgba(140, 228, 255, 0.14);
}

.at-fbtn-t {
  font-size: 13px;
  line-height: 18px;
  color: @atri-text;
  text-align: center;
}

.at-fbtn-t-on {
  color: @atri-gold;
  font-weight: 600;
}

.at-fbtn-t-gold {
  color: @atri-gold;
}

.at-fbtn-t-dim {
  color: @atri-text-dim;
}

/* ---------------- 通用弹窗 (Chapters / Save / Load / Backlog / Config) ---------------- */
.at-modal-root {
  width: 960px;
  height: 266px;
  flex-direction: column;
  background-color: @atri-bg-deep;
}

.at-modal-top {
  width: 960px;
  height: 38px;
  flex-grow: 0;
  flex-shrink: 0;
  flex-direction: row;
  align-items: center;
  padding-left: 18px;
  padding-right: 18px;
  background-color: #0F2E4B;
  border-bottom-width: 1px;
  border-bottom-color: @atri-cyan-border;
}

.at-modal-title {
  font-size: 16px;
  line-height: 22px;
  font-weight: 600;
  color: @atri-text;
}

.at-modal-sub {
  margin-left: 12px;
  font-size: 12px;
  line-height: 18px;
  color: @atri-text-sub;
}

.at-toast-t {
  margin-right: 12px;
  font-size: 12px;
  line-height: 18px;
  color: @atri-gold;
}

.at-auto-load-btn {
  height: 26px;
  padding-left: 12px;
  padding-right: 12px;
  margin-right: 10px;
  border-radius: 6px;
  background-color: @atri-gold-soft;
  border-width: 1px;
  border-color: @atri-gold;
  flex-direction: row;
  align-items: center;
  justify-content: center;
}

.at-auto-load-t {
  font-size: 12px;
  line-height: 16px;
  color: @atri-gold;
}

.at-home-btn {
  height: 26px;
  padding-left: 14px;
  padding-right: 14px;
  margin-right: 10px;
  border-radius: 6px;
  background-color: #2B2433;
  border-width: 1px;
  border-color: @atri-gold;
  flex-direction: row;
  align-items: center;
  justify-content: center;
}

.at-home-t {
  font-size: 13px;
  line-height: 18px;
  color: @atri-gold;
}

.at-back-btn {
  height: 26px;
  padding-left: 16px;
  padding-right: 16px;
  border-radius: 6px;
  background-color: #1A5C88;
  border-width: 1px;
  border-color: @atri-cyan-bright;
  flex-direction: row;
  align-items: center;
  justify-content: center;
}

.at-back-t {
  font-size: 13px;
  line-height: 18px;
  color: @atri-text;
}

.at-modal-foot {
  width: 960px;
  height: 22px;
  flex-grow: 0;
  flex-shrink: 0;
  flex-direction: row;
  justify-content: center;
  align-items: center;
  background-color: #0B1F34;
  border-top-width: 1px;
  border-top-color: rgba(86, 197, 234, 0.25);
}

.at-modal-foot-t {
  font-size: 11px;
  line-height: 16px;
  color: @atri-text-dim;
}

/* ---------------- 章节选择列表 ---------------- */
.at-ch-scroll {
  width: 924px;
  height: 200px;
  margin-left: 18px;
  margin-top: 6px;
  flex-grow: 0;
  flex-shrink: 0;
}

.at-ch-row {
  width: 924px;
  height: 40px;
  margin-bottom: 6px;
  padding-left: 14px;
  padding-right: 14px;
  border-radius: 8px;
  background-color: #102B48;
  border-width: 1px;
  border-color: rgba(140, 228, 255, 0.24);
  flex-direction: row;
  align-items: center;
}

.at-ch-row:active {
  opacity: 0.78;
}

.at-ch-row-gold {
  background-color: #2B2418;
  border-color: @atri-gold;
}

.at-ch-num-box {
  width: 30px;
  height: 22px;
  margin-right: 10px;
  border-radius: 4px;
  background-color: @atri-cyan-soft;
  flex-direction: row;
  justify-content: center;
  align-items: center;
  flex-grow: 0;
  flex-shrink: 0;
}

.at-ch-num {
  font-size: 12px;
  line-height: 16px;
  font-weight: 600;
  color: @atri-cyan-bright;
  text-align: center;
}

.at-ch-id {
  width: 52px;
  font-size: 12px;
  line-height: 18px;
  color: @atri-text-dim;
  flex-grow: 0;
  flex-shrink: 0;
}

.at-ch-title-box {
  height: 22px;
  overflow: hidden;
  flex-grow: 1;
  flex-shrink: 1;
  flex-basis: 0%;
  flex-direction: row;
  align-items: center;
}

.at-ch-title {
  font-size: 15px;
  line-height: 22px;
  font-weight: 600;
  color: @atri-text;
}

.at-ch-title-gold {
  color: @atri-gold;
}

.at-ch-tag {
  height: 20px;
  padding-left: 8px;
  padding-right: 8px;
  margin-right: 12px;
  border-radius: 4px;
  background-color: @atri-cyan-soft;
  border-width: 1px;
  border-color: @atri-cyan;
  flex-direction: row;
  align-items: center;
  justify-content: center;
  flex-grow: 0;
  flex-shrink: 0;
}

.at-ch-tag-gold {
  background-color: @atri-gold-soft;
  border-color: @atri-gold;
}

.at-ch-tag-t {
  font-size: 11px;
  line-height: 15px;
  color: @atri-cyan-bright;
}

.at-ch-tag-t-gold {
  color: @atri-gold;
}

.at-ch-count {
  width: 66px;
  font-size: 12px;
  line-height: 18px;
  color: @atri-text-sub;
  text-align: right;
  flex-grow: 0;
  flex-shrink: 0;
}

/* ---------------- 存/读档 2x3 网格 ---------------- */
.at-slot-grid {
  width: 960px;
  height: 206px;
  flex-grow: 0;
  flex-shrink: 0;
  flex-direction: row;
  flex-wrap: wrap;
  padding-left: 18px;
  padding-right: 18px;
  padding-top: 10px;
  justify-content: space-between;
}

.at-slot-card {
  width: 300px;
  height: 88px;
  margin-bottom: 10px;
  padding-left: 12px;
  padding-right: 12px;
  padding-top: 8px;
  padding-bottom: 8px;
  border-radius: 8px;
  background-color: #0E253E;
  border-width: 1px;
  border-color: rgba(140, 228, 255, 0.24);
  flex-direction: column;
  justify-content: space-between;
}

.at-slot-card:active {
  opacity: 0.78;
}

.at-slot-used {
  background-color: #133558;
  border-color: @atri-cyan;
}

.at-slot-head {
  width: 274px;
  height: 18px;
  flex-direction: row;
  justify-content: space-between;
  align-items: center;
}

.at-slot-name {
  font-size: 13px;
  line-height: 18px;
  font-weight: 600;
  color: @atri-text-dim;
}

.at-slot-name-on {
  color: @atri-gold;
}

.at-slot-prog {
  font-size: 11px;
  line-height: 16px;
  color: @atri-cyan-bright;
}

.at-slot-mid {
  width: 274px;
  height: 30px;
  overflow: hidden;
  flex-direction: row;
  align-items: center;
}

.at-slot-excerpt {
  font-size: 12px;
  line-height: 18px;
  color: @atri-text;
}

.at-slot-foot {
  width: 274px;
  height: 16px;
  flex-direction: row;
  justify-content: space-between;
  align-items: center;
}

.at-slot-sp {
  font-size: 11px;
  line-height: 15px;
  color: @atri-text-sub;
}

.at-slot-time {
  font-size: 11px;
  line-height: 15px;
  color: @atri-text-dim;
}

/* ---------------- 对话履历 ---------------- */
.at-log-scroll {
  width: 924px;
  height: 214px;
  margin-left: 18px;
  margin-top: 8px;
  flex-grow: 0;
  flex-shrink: 0;
}

.at-log-empty {
  width: 924px;
  height: 180px;
  flex-direction: row;
  justify-content: center;
  align-items: center;
}

.at-log-empty-t {
  font-size: 15px;
  line-height: 22px;
  color: @atri-text-dim;
}

.at-log-card {
  width: 924px;
  padding-left: 14px;
  padding-right: 14px;
  padding-top: 8px;
  padding-bottom: 8px;
  margin-bottom: 8px;
  border-radius: 8px;
  background-color: #102B48;
  border-width: 1px;
  border-color: rgba(140, 228, 255, 0.22);
  flex-direction: column;
}

.at-log-head {
  width: 894px;
  height: 22px;
  flex-direction: row;
  align-items: center;
  margin-bottom: 4px;
}

.at-log-sp {
  font-size: 13px;
  line-height: 18px;
  font-weight: 600;
  color: @atri-cyan-bright;
}

.at-log-sp-gold {
  color: @atri-gold;
}

.at-log-id {
  margin-left: 10px;
  font-size: 11px;
  line-height: 16px;
  color: @atri-text-dim;
}

.at-log-rep {
  height: 20px;
  padding-left: 10px;
  padding-right: 10px;
  border-radius: 4px;
  background-color: @atri-cyan-soft;
  border-width: 1px;
  border-color: @atri-cyan;
  flex-direction: row;
  align-items: center;
  justify-content: center;
}

.at-log-rep-t {
  font-size: 11px;
  line-height: 15px;
  color: @atri-cyan-bright;
}

.at-log-text {
  width: 894px;
  font-size: 14px;
  line-height: 22px;
  color: @atri-text;
}

/* ---------------- 系统设置 ---------------- */
.at-cfg-body {
  width: 960px;
  height: 206px;
  flex-grow: 0;
  flex-shrink: 0;
  flex-direction: column;
  justify-content: center;
  padding-left: 48px;
  padding-right: 48px;
}

.at-cfg-row {
  width: 864px;
  height: 42px;
  margin-bottom: 6px;
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  padding-left: 18px;
  padding-right: 18px;
  border-radius: 8px;
  background-color: #102B48;
  border-width: 1px;
  border-color: rgba(140, 228, 255, 0.22);
}

.at-cfg-label {
  width: 180px;
  font-size: 14px;
  line-height: 20px;
  color: @atri-text;
}

.at-cfg-opts {
  width: 560px;
  height: 30px;
  flex-direction: row;
  align-items: center;
  justify-content: flex-end;
}

.at-cfg-chip {
  width: 82px;
  height: 28px;
  margin-left: 10px;
  border-radius: 6px;
  background-color: #0D2238;
  border-width: 1px;
  border-color: rgba(140, 228, 255, 0.26);
  flex-direction: row;
  justify-content: center;
  align-items: center;
}

.at-cfg-chip-w {
  width: 102px;
  height: 28px;
  margin-left: 10px;
  border-radius: 6px;
  background-color: #0D2238;
  border-width: 1px;
  border-color: rgba(140, 228, 255, 0.26);
  flex-direction: row;
  justify-content: center;
  align-items: center;
}

.at-cfg-chip-on {
  background-color: #1A5C88;
  border-color: @atri-gold;
}

.at-cfg-chip-t {
  font-size: 13px;
  line-height: 18px;
  color: @atri-text-sub;
  text-align: center;
}

.at-cfg-chip-t-on {
  color: @atri-gold;
  font-weight: 600;
}

/* ---------------- 赞助作者弹窗 ---------------- */
.at-sponsor-body {
  width: 960px;
  height: 228px;
  flex-grow: 0;
  flex-shrink: 0;
  flex-direction: row;
  justify-content: center;
  align-items: center;
  background-color: @atri-bg-deep;
}

.at-sponsor-qr-box {
  width: 214px;
  height: 214px;
  border-radius: 10px;
  background-color: #FFFFFF;
  border-width: 1px;
  border-color: @atri-gold;
  flex-grow: 0;
  flex-shrink: 0;
  flex-direction: row;
  justify-content: center;
  align-items: center;
}

.at-sponsor-qr {
  width: 200px;
  height: 200px;
}

.at-sponsor-info {
  width: 340px;
  margin-left: 36px;
  flex-grow: 0;
  flex-shrink: 0;
  flex-direction: column;
  justify-content: center;
  align-items: flex-start;
}

.at-sponsor-quote {
  font-size: 18px;
  line-height: 26px;
  font-weight: 600;
  color: @atri-gold;
}

.at-sponsor-author {
  margin-top: 8px;
  font-size: 15px;
  line-height: 22px;
  color: @atri-cyan-bright;
}

.at-sponsor-divider {
  width: 280px;
  height: 1px;
  margin-top: 14px;
  margin-bottom: 14px;
  background-color: rgba(140, 228, 255, 0.25);
}

.at-sponsor-tip {
  font-size: 13px;
  line-height: 20px;
  color: @atri-text;
}

.at-sponsor-note {
  margin-top: 4px;
  font-size: 12px;
  line-height: 18px;
  color: @atri-text-dim;
}
</style>

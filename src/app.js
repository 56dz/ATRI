import { BasePage } from './base-page.js';
import { stopEngineSync } from './services/native.js';

const DESIGN_WIDTH = 960;

class App extends $falcon.App {
  constructor() {
    super();
  }

  onLaunch(options) {
    super.onLaunch(options);
    this.setViewPort(DESIGN_WIDTH);
    $falcon.useDefaultBasePageClass(BasePage);
  }

  onShow() {
    super.onShow();
  }

  onHide() {
    super.onHide();
    // 铁律：页面级 onHide/onUnload 在部分固件不触发，KMS 平面与音频必须在 App.onHide 释放
    try {
      stopEngineSync();
    } catch (e) {}
  }

  onDestroy() {
    try {
      stopEngineSync();
    } catch (e) {}
    super.onDestroy();
  }
}

export default App;

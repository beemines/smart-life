const SmartLifeFooter = {
  template: `
    <div class="foot">
    <div class="foot-box" :class="{active: activeBtn === 1}" @click="toPage(1)">
      <div class="foot-view"><i class="el-icon-s-home"></i></div>
      <div class="foot-text">首页</div>
    </div>
    <div class="foot-box" :class="{active: activeBtn === 2}" @click="toPage(2)">
      <div class="foot-view"><i class="el-icon-trophy"></i></div>
      <div class="foot-text">榜单</div>
    </div>
    <div class="foot-box foot-box--publish" @click="toPage(0)">
      <button type="button" class="foot-publish-pill">+ 发笔记</button>
    </div>
    <div class="foot-box" :class="{active: activeBtn === 3}" @click="toPage(3)">
      <div class="foot-view"><i class="el-icon-tickets"></i></div>
      <div class="foot-text">订单</div>
    </div>
    <div class="foot-box" :class="{active: activeBtn === 4}" @click="toPage(4)">
      <div class="foot-view"><i class="el-icon-user"></i></div>
      <div class="foot-text">我的</div>
    </div>
  </div>
  `,
  data() {
    return {};
  },
  props: ['activeBtn'],
  methods: {
    toPage(i) {
      if (i === 0) {
        location.href = "/blog-edit.html";
      } else if (i === 1) {
        location.href = "/";
      } else if (i === 2) {
        location.href = "/shop-list.html?type=10001&name=" + encodeURIComponent("美食") + "&sortBy=score";
      } else if (i === 3) {
        location.href = "/info.html#orders";
      } else if (i === 4) {
        location.href = "/info.html";
      }
    }
  }
};

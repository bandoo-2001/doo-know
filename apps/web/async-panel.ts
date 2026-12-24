import { defineAsyncComponent, defineComponent, h, type Component } from 'vue';
import LoadingState from './components/LoadingState.vue';

const waiting = defineComponent({
  inheritAttrs: false,
  setup: () => () => h(LoadingState, { variant: 'inline', label: '正在加载…' }),
});
const failed = defineComponent({
  inheritAttrs: false,
  setup: () => () =>
    h(
      'p',
      { role: 'alert', class: 'editor-warning' },
      '暂时无法加载，请检查网络后重新打开此页面。',
    ),
});

export function asyncPanel<T extends Component>(loader: () => Promise<{ default: T }>) {
  return defineAsyncComponent<T>({
    loader,
    loadingComponent: waiting,
    errorComponent: failed,
    delay: 160,
    onError(_error, retry, fail, attempts) {
      if (attempts === 1) retry();
      else fail();
    },
  });
}

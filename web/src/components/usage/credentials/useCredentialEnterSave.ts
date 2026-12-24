import { useRef, type KeyboardEvent } from 'react'

// 确认或取消输入法候选词时，不应提交或关闭编辑器。
export function useCredentialEnterSave(save: () => Promise<void>, cancel?: () => void) {
  const composing = useRef(false)
  return {
    onCompositionStart: () => { composing.current = true },
    onCompositionEnd: () => { composing.current = false },
    onBlur: () => { composing.current = false },
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (!(event.target instanceof HTMLInputElement) || event.target.type !== 'text') return
      const isComposing = composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229
      if (event.key === 'Escape') {
        if (isComposing || cancel) event.stopPropagation()
        if (!isComposing) cancel?.()
        return
      }
      if (event.key !== 'Enter') return
      event.preventDefault()
      // 部分浏览器确认候选词时已结束 composition，但仍以 229 标记该按键。
      if (isComposing) return
      void save()
    },
  }
}

// LINUX DO 微应用入口：和网页版同一套界面，接口走平台网络、付款跳到网页版
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
// 平台的内容安全策略不让脚本往页面插 <style>，提示框的样式直接打进 app.css
import 'sonner/dist/styles.css'
import App from './App.tsx'
import { startMapp } from '@/lib/mapp'

startMapp()
  .catch(() => {
    // 平台能力缺一两个也照常显示
  })
  .finally(() => {
    createRoot(document.getElementById('root')!).render(
      <StrictMode>
        <App />
      </StrictMode>,
    )
  })

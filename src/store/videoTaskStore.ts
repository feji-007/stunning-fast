import { create } from 'zustand'
import { tasksApi } from '../api/client'
import type { GenerateVideoParams } from '../../electron/shared/ipc'

// 视频生成任务状态独立于页面组件存在：
// 页面切换（组件卸载）时任务仍在主进程轮询，进度与结果统一保存在该 store，
// 返回视频生成页后可继续展示进行中的进度或最终结果。

export interface VideoTaskMeta {
  providerId: string
  modelId: string
  genMode: 't2v' | 'i2v'
  resolution: string
  ratio: string
  duration: string
  prompt: string
  imageUrl: string
}

type TaskStatus = 'idle' | 'running' | 'success' | 'error'

interface VideoTaskState {
  status: TaskStatus
  progress: string | null
  videoUrl: string | null
  error: string | null
  /** 任务结束计数：每次结束自增，页面据此刷新历史任务列表 */
  completedVersion: number
  start: (opts: {
    params: GenerateVideoParams | null
    demoMessage?: string
    meta: VideoTaskMeta
  }) => Promise<void>
}

// 进度事件只需注册一次；模块级注册可保证组件卸载后仍能接收主进程推送。
let progressBound = false
function bindProgress() {
  if (progressBound || !window.api?.onVideoProgress) return
  progressBound = true
  window.api.onVideoProgress((p) => {
    if (!p?.message) return
    useVideoTaskStore.setState((s) => (s.status === 'running' ? { progress: p.message! } : {}))
  })
}

export const useVideoTaskStore = create<VideoTaskState>()((set, get) => ({
  status: 'idle',
  progress: null,
  videoUrl: null,
  error: null,
  completedVersion: 0,

  start: async ({ params, demoMessage, meta }) => {
    // 同一时间只允许一个生成任务
    if (get().status === 'running') return
    bindProgress()
    set({ status: 'running', progress: null, videoUrl: null, error: null })

    let recordStatus: 'success' | 'fail' = 'fail'
    let videoUrlOut = ''
    let errMsgOut = ''

    try {
      if (!params) {
        // 供应商尚未配置协议：保留原有演示提示行为
        set({ progress: '演示生成中...' })
        await new Promise((r) => setTimeout(r, 1200))
        set({
          status: 'error',
          progress: null,
          error: demoMessage ?? '该供应商尚未配置生成协议，请先在后台「供应商管理」中补全后重试。'
        })
        recordStatus = 'success'
      } else {
        const result = await window.api.generateVideo(params)
        videoUrlOut = result.videoUrl ?? ''
        set({ status: 'success', progress: '生成完成', videoUrl: videoUrlOut })
        recordStatus = 'success'
      }
    } catch (e: any) {
      errMsgOut = e?.message ?? '生成失败'
      set({ status: 'error', progress: null, error: errMsgOut })
    } finally {
      try {
        await tasksApi.record({
          providerId: meta.providerId,
          modelId: meta.modelId,
          genMode: meta.genMode,
          status: recordStatus,
          resolution: meta.resolution,
          ratio: meta.ratio,
          duration: meta.duration,
          prompt: meta.prompt,
          imageUrl: meta.imageUrl,
          // data URL（如 Sora 内容内联）体积过大，不写入任务记录
          videoUrl: videoUrlOut.startsWith('data:') ? '' : videoUrlOut,
          errorMessage: errMsgOut
        })
      } catch {}
      set((s) => ({ completedVersion: s.completedVersion + 1 }))
    }
  }
}))

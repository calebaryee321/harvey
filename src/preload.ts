import { contextBridge, ipcRenderer } from 'electron';

export interface HarveyApi {
  ready(): void;
  send(text: string): void;
  stop(): void;
  newChat(): void;
  signIn(): void;
  setModel(id: string): void;
  setSpeak(enabled: boolean): void;
  setConversation(enabled: boolean): void;
  listen(): void;
  confirm(accepted: boolean): void;
  hide(): void;
  onState(handler: (state: unknown) => void): () => void;
}

const api: HarveyApi = {
  ready: () => ipcRenderer.send('harvey:ready'),
  send: text => ipcRenderer.send('harvey:send', text),
  stop: () => ipcRenderer.send('harvey:stop'),
  newChat: () => ipcRenderer.send('harvey:new-chat'),
  signIn: () => ipcRenderer.send('harvey:sign-in'),
  setModel: id => ipcRenderer.send('harvey:set-model', id),
  setSpeak: enabled => ipcRenderer.send('harvey:set-speak', enabled),
  setConversation: enabled => ipcRenderer.send('harvey:set-conversation', enabled),
  listen: () => ipcRenderer.send('harvey:listen'),
  confirm: accepted => ipcRenderer.send('harvey:confirm', accepted),
  hide: () => ipcRenderer.send('harvey:hide'),
  onState: handler => {
    const listener = (_event: Electron.IpcRendererEvent, state: unknown) => handler(state);
    ipcRenderer.on('harvey:state', listener);
    return () => ipcRenderer.removeListener('harvey:state', listener);
  }
};

contextBridge.exposeInMainWorld('harvey', api);

ipcRenderer.on('harvey:focus-input', () => {
  window.dispatchEvent(new Event('harvey-focus-input'));
});

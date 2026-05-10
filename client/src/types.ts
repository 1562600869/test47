export interface ChatMessage {
  id: string;
  text: string;
  sender: 'me' | 'other';
  timestamp: Date;
}

export interface ConnectionQuality {
  signalStrength: number;
  packetLoss: number;
  latency: number;
}

export type CallStatus = 'idle' | 'waiting' | 'connecting' | 'connected' | 'disconnected';

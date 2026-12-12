// Shared types (JSDoc in the .js files refers to these via import('./types'))

export interface TsClient {
    nick: string;
    uid: string;
    channel: string;
    away: boolean;
    awayMessage: string;
    inputMuted: boolean;
    outputMuted: boolean;
    idleMin: number;
    country: string;
}

export interface TsServer {
    name: string;
    clientsOnline: number;
    maxClients: number;
    ip: string;
    port: number;
    /** time of the TSViewer query in ms, 0 if unknown */
    queryTime: number;
    clients: TsClient[];
}

export interface PersonDef {
    name: string;
    uids: string[];
    nickPrefix: string;
}

export interface ChipItem {
    label: string;
    client: TsClient;
}

export interface ServerDef {
    key: string;
    id: number;
    name: string;
}

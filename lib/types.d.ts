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

export interface DisplayOptions {
    warnMin: number;
    awayMin: number;
    hideInactive: boolean;
    groupByChannel: boolean;
    /** comma separated parts, a channel path must contain one of them */
    channelFilter: string;
    /** comma separated parts, channel paths containing one of them are hidden */
    channelExclude: string;
}

export interface SearchHit {
    id: number;
    name: string;
    online: boolean;
    clients: string;
    address: string;
}

export interface Banner {
    key: string;
    name: string;
    w: number;
    h: number;
    /** image address, empty if not known yet */
    url: string;
}

export interface ServerDef {
    key: string;
    id: number;
    name: string;
}

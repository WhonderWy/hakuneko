import DownloadJob from './DownloadJob.mjs';

const statusDefinitions = {
    queued: 'queued', // chapter/manga that is queued for download to the users device
};

export default class DownloadManager extends EventTarget {

    constructor() {
        super();
        this.queue = [];
        // keeps track of the last failed download per (connector, series, chapter) key
        // -> used to prevent retrying failed chapter downloads within the cooldown window
        this.failedDownloads = {};
        this.worker = setInterval( this.processQueue.bind( this ), 250 );
        this._loadFailedDownloads();
    }

    /**
     * Load the persisted failed download timestamps from the storage.
     */
    async _loadFailedDownloads() {
        try {
            let data = await Engine.Storage.loadConfig( 'downloadFailures' );
            if( data && typeof data === 'object' ) {
                this.failedDownloads = data;
            }
        } catch( error ) {
            // ignore loading errors and start with an empty failure list
        }
    }

    /**
     * Build a unique key for the (connector, series, chapter) combination.
     */
    getDownloadKey( chapter ) {
        let manga = chapter ? chapter.manga : undefined;
        let connector = manga ? manga.connector : undefined;
        let seriesID = manga ? manga.id : 'unknown';
        let chapterID = chapter ? chapter.id : 'unknown';
        return `${connector ? connector.id : 'unknown' }::${seriesID}::${chapterID}`;
    }

    /**
     * Resolve the retry cooldown in days for the supplied chapter.
     * Precedence: series override -> connector (website) default -> global default (7 days).
     */
    getDownloadCooldownDays( chapter ) {
        let cooldownDays = 7; // default safeguard

        // series override (manga level) - if configured, it takes precedence over the defaults
        // (not yet exposed by the manga model, will be used once per series configuration is available)

        // connector (website) default
        if( chapter && chapter.manga && chapter.manga.connector && chapter.manga.connector.config && chapter.manga.connector.config['retryCooldownDays'] ) {
            let connectorCooldownDays = parseInt( chapter.manga.connector.config['retryCooldownDays'].value );
            if( !isNaN( connectorCooldownDays ) && connectorCooldownDays > 0 ) {
                cooldownDays = connectorCooldownDays;
            }
        }

        // global default
        if( Engine.Settings && Engine.Settings.retryCooldownDays && Engine.Settings.retryCooldownDays.value ) {
            let globalCooldownDays = parseInt( Engine.Settings.retryCooldownDays.value );
            if( !isNaN( globalCooldownDays ) && globalCooldownDays > 0 ) {
                cooldownDays = globalCooldownDays;
            }
        }

        return cooldownDays;
    }

    /**
     * Check if a chapter download failed recently and shall not be retried within the cooldown window.
     */
    hasRecentFailure( chapter, cooldownDays ) {
        if( !chapter ) {
            return false;
        }
        let resolvedCooldownDays = cooldownDays ? cooldownDays : this.getDownloadCooldownDays( chapter );
        let failedDownloads = this.failedDownloads ? this.failedDownloads : {};
        let downloadKey = this.getDownloadKey( chapter );
        if( !failedDownloads[ downloadKey ] ) {
            return false;
        }
        let elapsedMilliseconds = Date.now() - failedDownloads[ downloadKey ];
        let cooldownMilliseconds = ( resolvedCooldownDays ? resolvedCooldownDays : 7 ) * 24 * 60 * 60 * 1000;
        return elapsedMilliseconds < cooldownMilliseconds;
    }

    /**
     * Record a failed download attempt for the (connector, series, chapter) combination.
     */
    recordDownloadFailure( chapter ) {
        if( !chapter ) {
            return;
        }
        let downloadKey = this.getDownloadKey( chapter );
        this.failedDownloads[ downloadKey ] = Date.now();
        Engine.Storage.saveConfig( 'downloadFailures', this.failedDownloads, 2 )
            .then( () => {} )
            .catch( () => {} );
    }

    /**
     * Clear the recorded failure for the (connector, series, chapter) combination.
     */
    clearDownloadFailure( chapter ) {
        if( !chapter ) {
            return;
        }
        let downloadKey = this.getDownloadKey( chapter );
        delete this.failedDownloads[ downloadKey ];
        Engine.Storage.saveConfig( 'downloadFailures', this.failedDownloads, 2 )
            .then( () => {} )
            .catch( () => {} );
    }

    /**
     * Add a new job to the download queue.
     */
    addDownload( chapter ) {
        let manga = chapter.manga;
        let connector = manga.connector;

        if( !this.queue[connector.id] ) {
            this.queue[connector.id] = [];
            this.queue[connector.id].activeCount = 0;
        }
        // create a job for the chapter and add the job to the download queue (if not already exist)
        let job = new DownloadJob( chapter );
        let jobExist = this.queue[connector.id].find( ( item ) => {
            return job.isSame( item );
        });
        if( !jobExist ) {
            // cannot dispatch the same event twice => create new event
            job.addEventListener('updated', evt => this.dispatchEvent(new CustomEvent(evt.type, evt)));
            if (chapter.manga.connector.label === "Yanmaga") {
                console.log(`Did not queue Yanmaga: ${chapter.title} as it's broken right now`);
            } else {
                this.queue[connector.id].push( job );
                job.setStatus( statusDefinitions.queued );
            }
        }
    }

    /**
     *
     */
    processQueue() {
        // find a connector in queue that has downloads available and is not locked
        for( let connectorID in this.queue ) {
            // check if queue is not empty, there are no active jobs for this connector and the connector is not locked internally through other requests
            if( this.queue[connectorID].length > 0 && this.queue[connectorID].activeCount < 1 && !this.queue[connectorID][0].chapter.manga.connector.isLocked ) {
                this.queue[connectorID].activeCount++;
                let job = this.queue[connectorID].shift();
                job.downloadPages( '', () => {
                    this.queue[connectorID].activeCount--;
                });
            }
        }
    }
}
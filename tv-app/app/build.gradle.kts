plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.lancast.tv"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.lancast.tv"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "0.1.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
            excludes += "/META-INF/versions/9/OSGI-INF/MANIFEST.MF"
            excludes += "/META-INF/OSGI-INF/MANIFEST.MF"
            excludes += "/META-INF/{INDEX.LIST,DEPENDENCIES,LICENSE,NOTICE}"
        }
    }
}

dependencies {
    implementation("org.nanohttpd:nanohttpd:2.3.1")
    implementation("org.nanohttpd:nanohttpd-websocket:2.3.1")
    implementation("io.github.webrtc-sdk:android:125.6422.07")
    implementation("com.google.zxing:core:3.5.3")
    implementation("org.bouncycastle:bcpkix-jdk18on:1.78.1")
}

// Keep the control page under web/ as the single source of truth: copy it into
// app assets before every build so the TV server serves the current version.
val copyWebAssets = tasks.register<Copy>("copyWebAssets") {
    from(rootProject.file("../web"))
    into(layout.projectDirectory.dir("src/main/assets/www"))
    exclude("receiver.html") // dev-only page, not served by the TV
}

tasks.named("preBuild") {
    dependsOn(copyWebAssets)
}

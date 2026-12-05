plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.sing.karaoke"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.sing.karaoke"
        minSdk = 26
        targetSdk = 35
        // 버전 관리: 기능 추가 시 versionName(MAJOR.MINOR.PATCH)과 versionCode(+1)를 함께 올리고 CHANGELOG.md에 기록
        versionCode = 14
        versionName = "1.10.0"
    }

    buildFeatures {
        buildConfig = true
    }

    // 서명: 항상 같은 키로 서명해야 새 버전을 덮어서 설치할 수 있다(곡 목록 유지).
    // GitHub Actions에서는 저장소 Secret(SIGNING_KEYSTORE_B64, SIGNING_STORE_PASSWORD)으로 받은 키를 쓰고,
    // 없으면 디버그 키로 서명한다(이 경우 빌드마다 키가 달라 업데이트 시 재설치 필요).
    val storePath = System.getenv("SIGNING_STORE_FILE")
    signingConfigs {
        if (!storePath.isNullOrBlank() && file(storePath).exists()) {
            create("release") {
                storeFile = file(storePath)
                val pw = System.getenv("SIGNING_STORE_PASSWORD")
                storePassword = pw
                keyAlias = System.getenv("SIGNING_KEY_ALIAS").takeUnless { it.isNullOrBlank() } ?: "earllnsing"
                keyPassword = System.getenv("SIGNING_KEY_PASSWORD").takeUnless { it.isNullOrBlank() } ?: pw
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.webkit:webkit:1.12.1")
}
